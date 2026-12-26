// @vitest-environment jsdom
// A FlowView, <OpenFlowView> and the layout editor mounted inside a host app
// (a stand-in for a React app that mounts the view in a lazy chunk): unmount
// gives the WebGL context back, remounts work, views have their own contexts,
// a lost context pauses the view and tells the host, no listener is left
// behind, and the quality settings (defaults exactly as before). jsdom has no
// WebGL: three's WebGLRenderer is a stand-in that records what is asked of it.
import { act, cleanup, render } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => {
  const made: FakeRenderer[] = [];
  class FakeRenderer {
    domElement = document.createElement('canvas');
    shadowMap = { enabled: false, type: 0 };
    info = { render: { calls: 0, triangles: 0 } };
    capabilities = { getMaxAnisotropy: () => 8 };
    outputColorSpace = '';
    toneMapping = 0;
    pixelRatio = 1;
    renders = 0;
    disposed = 0;
    contextLosses = 0;
    /** applyLighting makes an environment map only for a WebGL renderer. */
    readonly isWebGLRenderer = true;
    constructor(readonly params: Record<string, unknown> = {}) {
      made.push(this);
    }
    setPixelRatio(r: number) {
      this.pixelRatio = r;
    }
    setSize() {}
    render() {
      this.renders++;
    }
    dispose() {
      this.disposed++;
    }
    forceContextLoss() {
      this.contextLosses++;
    }
  }
  /** three's environment-map generator, recording what is made and freed (it needs a real GL context). */
  const envs: { generator: FakePMREM; texture: { dispose(): void; disposed: number } }[] = [];
  class FakePMREM {
    disposed = 0;
    constructor(readonly renderer: unknown) {}
    fromScene() {
      const texture = { isTexture: true, disposed: 0, dispose() {
        this.disposed++;
      } };
      envs.push({ generator: this, texture });
      return { texture };
    }
    dispose() {
      this.disposed++;
    }
  }
  return { made, FakeRenderer, envs, FakePMREM };
});
vi.mock('three', async (importOriginal) => ({ ...(await importOriginal<object>()), WebGLRenderer: fake.FakeRenderer, PMREMGenerator: fake.FakePMREM }));

const { Mesh, MeshStandardMaterial, BoxGeometry, Texture } = await import('three');
const { FlowView } = await import('../src/three/view.js');
const { OpenFlowView } = await import('../src/react/index.js');
const { mountLayoutEditor } = await import('../src/editor/three.js');
const { Path, Simulation, Sink, Source, Station, vec3 } = await import('../src/core/index.js');
type View = InstanceType<typeof FlowView>;

function sim() {
  const s = new Simulation({ seed: 3 });
  const sink = new Sink(s, { id: 'sink' });
  const st = new Station(s, { id: 'st', position: vec3(5, 0.8, 0), processTime: 3, output: sink });
  const t = s.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(5, 0.8, 0)) }).connect(st);
  new Source(s, { id: 'in', output: t, interval: () => s.rng.exp(4) });
  return s;
}
const box = () => {
  const el = document.createElement('div');
  document.body.append(el);
  return el;
};
const lastRenderer = () => fake.made[fake.made.length - 1]!;

/** Every listener openflow3d or three.js added to any event target and did not remove again, and resize observers still observing. */
function listenerLedger() {
  const live = new Map<string, number>();
  const add = EventTarget.prototype.addEventListener;
  const remove = EventTarget.prototype.removeEventListener;
  const ids = new WeakMap<object, number>();
  let n = 0;
  const id = (o: object) => (ids.has(o) ? ids.get(o)! : (ids.set(o, ++n), n));
  const keyOf = (t: object, type: string, fn: unknown, opts: unknown) =>
    `${(t as { nodeName?: string }).nodeName ?? t.constructor.name}#${id(t)}:${type}:${fn && typeof fn === 'object' ? id(fn) : id(fn as object)}:${typeof opts === 'boolean' ? opts : !!(opts as { capture?: boolean } | undefined)?.capture}`;
  const addSpy = vi.spyOn(EventTarget.prototype, 'addEventListener').mockImplementation(function (this: EventTarget, type, fn, opts) {
    // jsdom's own (its selector engine) and React's root listeners (on the host's container, React's to keep) are not the view's.
    if (fn && !/node_modules[\\/](jsdom|@asamuzakjp|react-dom)[\\/]/.test(new Error().stack ?? '')) {
      const k = keyOf(this, type, fn, opts);
      live.set(k, (live.get(k) ?? 0) + 1);
    }
    return add.call(this, type, fn, opts);
  });
  const removeSpy = vi.spyOn(EventTarget.prototype, 'removeEventListener').mockImplementation(function (this: EventTarget, type, fn, opts) {
    if (fn) {
      const k = keyOf(this, type, fn, opts);
      if (live.get(k)) live.set(k, live.get(k)! - 1);
    }
    return remove.call(this, type, fn, opts);
  });
  let observing = 0;
  const RO = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    private on = 0;
    observe() {
      observing++, this.on++;
    }
    unobserve() {}
    disconnect() {
      observing -= this.on;
      this.on = 0;
    }
  } as unknown as typeof ResizeObserver;
  return {
    left: () => [...live.entries()].filter(([, c]) => c > 0).map(([k]) => k),
    observing: () => observing,
    restore() {
      addSpy.mockRestore();
      removeSpy.mockRestore();
      globalThis.ResizeObserver = RO;
    },
  };
}

beforeEach(() => fake.made.splice(0));
afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('a FlowView in a host app', () => {
  it('dispose gives the WebGL context back once, removes every listener and resize observer, and stops the frame loop', () => {
    const ledger = listenerLedger();
    const raf = vi.spyOn(globalThis, 'requestAnimationFrame');
    const caf = vi.spyOn(globalThis, 'cancelAnimationFrame');
    try {
      const v = new FlowView({ container: box(), source: sim(), autoplay: true });
      const r = lastRenderer();
      expect(ledger.left().length).toBeGreaterThan(0);
      expect(ledger.observing()).toBe(1);
      v.dispose();
      v.dispose(); // idempotent
      expect(r.disposed).toBe(1);
      expect(r.contextLosses).toBe(1);
      expect(r.domElement.isConnected).toBe(false);
      expect(ledger.left()).toEqual([]);
      expect(ledger.observing()).toBe(0);
      // The last frame asked for is cancelled.
      const last = raf.mock.results.at(-1)?.value;
      expect(caf.mock.calls.some(([h]) => h === last)).toBe(true);
    } finally {
      raf.mockRestore();
      caf.mockRestore();
      ledger.restore();
    }
  });

  it("leaves a renderer it was given alone (the host's to keep or release)", () => {
    const r = new fake.FakeRenderer();
    const v = new FlowView({ container: box(), source: sim(), renderer: r as never, autoplay: false });
    v.dispose();
    expect(r.disposed).toBe(0);
    expect(r.contextLosses).toBe(0);
  });

  it('mount, unmount and mount again: each view has its own context, and each is released', () => {
    const el = box();
    const a = new FlowView({ container: el, source: sim(), autoplay: false });
    const b = new FlowView({ container: box(), source: sim(), autoplay: false });
    const [ra, rb] = fake.made;
    expect(ra).not.toBe(rb);
    expect(ra!.domElement).not.toBe(rb!.domElement);
    a.dispose();
    expect([ra!.contextLosses, rb!.contextLosses]).toEqual([1, 0]);
    const c = new FlowView({ container: el, source: sim(), autoplay: false });
    expect(el.querySelectorAll('canvas')).toHaveLength(1);
    c.seek(5);
    expect(c.time).toBeGreaterThanOrEqual(5);
    b.dispose();
    c.dispose();
    expect(fake.made.map((r) => r.contextLosses)).toEqual([1, 1, 1]);
  });

  it('a lost context pauses the view and draws nothing; restored, it plays on; the host hears both', () => {
    const heard: string[] = [];
    const v: View = new FlowView({
      container: box(),
      source: sim(),
      autoplay: true,
      onContextLost: (x) => heard.push(`lost:${x === v}`),
      onContextRestored: (x) => heard.push(`restored:${x === v}`),
    });
    const r = lastRenderer();
    const lost = new Event('webglcontextlost', { cancelable: true });
    r.domElement.dispatchEvent(lost);
    expect(lost.defaultPrevented).toBe(true);
    expect(v.playing).toBe(false);
    expect(v.contextLost).toBe(true);
    const before = r.renders;
    v.seek(3); // draws nothing while lost, without an error
    expect(r.renders).toBe(before);
    r.domElement.dispatchEvent(new Event('webglcontextrestored'));
    expect(v.contextLost).toBe(false);
    expect(v.playing).toBe(true);
    expect(heard).toEqual(['lost:true', 'restored:true']);
    v.dispose();
  });

  it('a view paused when the context went stays paused when it comes back, and draws once', () => {
    const v = new FlowView({ container: box(), source: sim(), autoplay: false });
    const r = lastRenderer();
    r.domElement.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    const before = r.renders;
    r.domElement.dispatchEvent(new Event('webglcontextrestored'));
    expect(v.playing).toBe(false);
    expect(r.renders).toBe(before + 1);
    v.dispose();
  });

  it('paused while the context is lost, it stays paused when the context comes back (round 17)', () => {
    const v = new FlowView({ container: box(), source: sim(), autoplay: true });
    const r = lastRenderer();
    r.domElement.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    v.pause();
    r.domElement.dispatchEvent(new Event('webglcontextrestored'));
    expect(v.playing).toBe(false);
    // Played again while lost: plays on when it comes back.
    r.domElement.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    v.play();
    r.domElement.dispatchEvent(new Event('webglcontextrestored'));
    expect(v.playing).toBe(true);
    v.dispose();
  });

  it("restored with an environment map, the view makes it again and leaves the lost context's alone (round 17)", () => {
    fake.envs.splice(0);
    const v = new FlowView({ container: box(), source: sim(), autoplay: false, lighting: 'studio' });
    const r = lastRenderer() as unknown as { domElement: HTMLCanvasElement; isWebGLRenderer?: boolean };
    expect(fake.envs).toHaveLength(1);
    const old = fake.envs[0]!;
    expect(v.scene.environment).toBe(old.texture);
    r.domElement.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    r.domElement.dispatchEvent(new Event('webglcontextrestored'));
    // A new map from a new generator; the old ones are let go of, not freed (their GL objects belong to the lost context).
    expect(fake.envs).toHaveLength(2);
    expect(v.scene.environment).toBe(fake.envs[1]!.texture);
    expect([old.texture.disposed, old.generator.disposed]).toEqual([0, 0]);
    v.dispose();
    // Disposing the view frees the new ones only.
    expect([fake.envs[1]!.texture.disposed, fake.envs[1]!.generator.disposed, old.texture.disposed]).toEqual([1, 1, 0]);
  });

  it('two views on one page share no geometry or material (disposing one cannot free what the other draws)', () => {
    const gpu = (v: View) => {
      const out = new Set<unknown>();
      v.scene.traverse((o) => {
        const m = o as { geometry?: unknown; material?: unknown };
        if (m.geometry) out.add(m.geometry);
        for (const x of [m.material].flat()) if (x) out.add(x);
      });
      return out;
    };
    const a = new FlowView({ container: box(), source: sim(), autoplay: false, batch: false });
    const b = new FlowView({ container: box(), source: sim(), autoplay: false, batch: false });
    const ga = gpu(a);
    expect(ga.size).toBeGreaterThan(5);
    expect([...gpu(b)].filter((x) => ga.has(x))).toEqual([]);
    a.dispose();
    b.dispose();
  });
});

describe('<OpenFlowView> in a host app', () => {
  it('unmount releases the context once; StrictMode double mounts release the first; a remount works', () => {
    const source = sim();
    const lost = vi.fn();
    const { unmount } = render(
      <StrictMode>
        <div style={{ width: 300, height: 200 }}>
          <OpenFlowView source={source} autoplay={false} onContextLost={lost} />
        </div>
      </StrictMode>,
    );
    // StrictMode mounts, unmounts and mounts again: the first renderer is already given back.
    expect(fake.made.length).toBe(2);
    expect(fake.made.map((r) => r.contextLosses)).toEqual([1, 0]);
    act(() => lastRenderer().domElement.dispatchEvent(new Event('webglcontextlost', { cancelable: true })));
    expect(lost).toHaveBeenCalledTimes(1);
    unmount();
    expect(fake.made.map((r) => r.contextLosses)).toEqual([1, 1]);
    const again = render(<OpenFlowView source={sim()} autoplay={false} />);
    expect(fake.made.length).toBe(3);
    expect(lastRenderer().domElement.isConnected).toBe(true);
    again.unmount();
    expect(lastRenderer().contextLosses).toBe(1);
  });

  it('leaves no listener or resize observer behind after unmount', () => {
    const ledger = listenerLedger();
    try {
      const { unmount } = render(<OpenFlowView source={sim()} autoplay={false} />);
      unmount();
      expect(ledger.left()).toEqual([]);
      expect(ledger.observing()).toBe(0);
    } finally {
      ledger.restore();
    }
  });
});

describe('layout editor in a host app', () => {
  it('dispose gives back the one renderer its views share', async () => {
    const host = box();
    const ed = mountLayoutEditor(host, {
      settle: 0,
      scenario: {
        version: 1,
        nodes: [
          { type: 'source', id: 'in', output: 't', interval: 10 },
          { type: 'track', id: 't', speed: 1, exits: ['out'], path: { start: [0, 0.8, 0], heading: 0, segments: [{ straight: 5 }] } },
          { type: 'sink', id: 'out' },
        ],
      } as never,
    });
    ed.flush();
    ed.run();
    ed.edit();
    expect(fake.made.length).toBe(1);
    ed.dispose();
    ed.dispose();
    expect(fake.made[0]!.disposed).toBe(1);
    expect(fake.made[0]!.contextLosses).toBe(1);
  });
});

describe('quality settings', () => {
  const dpr = globalThis.devicePixelRatio;
  afterEach(() => (globalThis.devicePixelRatio = dpr));

  /** What the view set on the renderer and the sun, for comparison with what it always set. */
  const settings = (v: View) => {
    const r = v.renderer as unknown as InstanceType<typeof fake.FakeRenderer>;
    let sun: { castShadow: boolean; shadow: { mapSize: { x: number; y: number } } } | null = null;
    v.scene.traverse((o) => o.name === 'sun' && (sun = o as never));
    return {
      antialias: r.params.antialias,
      power: r.params.powerPreference,
      pixelRatio: r.pixelRatio,
      shadows: r.shadowMap.enabled,
      shadowType: r.shadowMap.type,
      cast: sun!.castShadow,
      map: [sun!.shadow.mapSize.x, sun!.shadow.mapSize.y],
      lodScale: v.loads.lodScale,
    };
  };

  it.each([
    [undefined, 3],
    ['high', 3],
    ['high', 1.25],
    ['low', 3],
    ['low', 0.5],
  ] as const)('quality %s at device pixel ratio %s: exactly the settings it always had', (quality, ratio) => {
    globalThis.devicePixelRatio = ratio;
    const v = new FlowView({ container: box(), source: sim(), autoplay: false, ...(quality && { quality }) });
    const low = quality === 'low';
    // The constructor's settings before quality options existed (low's shadow map size, 1024, is never used: its shadows are off).
    expect(settings(v)).toEqual({
      antialias: !low,
      power: low ? 'low-power' : 'high-performance',
      pixelRatio: low ? 1 : Math.min(2, ratio),
      shadows: !low,
      shadowType: 1, // PCFShadowMap
      cast: !low,
      map: [2048, 2048].map((x) => (low ? 1024 : x)),
      lodScale: 1,
    });
    expect(v.quality).toBe(low ? 'low' : 'high');
    v.dispose();
  });

  it('medium sits between; overrides go on top of a preset; theme.shadows false still means none', () => {
    globalThis.devicePixelRatio = 3;
    const m = new FlowView({ container: box(), source: sim(), autoplay: false, qualityOptions: { preset: 'medium' } });
    expect(settings(m)).toMatchObject({ antialias: true, pixelRatio: 1.5, shadows: true, map: [1024, 1024], lodScale: 0.75 });
    expect(m.quality).toBe('high');
    expect(m.qualitySettings).toEqual({ preset: 'medium', shadows: true, shadowMapSize: 1024, pixelRatio: 1.5, anisotropy: 0, lodScale: 0.75 });
    const o = new FlowView({ container: box(), source: sim(), autoplay: false, quality: 'low', qualityOptions: { shadows: true, shadowMapSize: 512 } });
    expect(settings(o)).toMatchObject({ antialias: false, pixelRatio: 1, shadows: true, cast: true, map: [512, 512] });
    const t = new FlowView({ container: box(), source: sim(), autoplay: false, theme: { shadows: false }, qualityOptions: { shadows: true } });
    expect(settings(t)).toMatchObject({ shadows: false, cast: false });
    for (const v of [m, o, t]) v.dispose();
  });

  it('setQuality changes the live view (a preset, or overrides on the settings in use) and draws', () => {
    globalThis.devicePixelRatio = 2;
    const v = new FlowView({ container: box(), source: sim(), autoplay: false });
    const r = lastRenderer();
    const before = r.renders;
    v.setQuality('low');
    expect(settings(v)).toMatchObject({ antialias: true, pixelRatio: 1, shadows: false, cast: false, map: [1024, 1024] });
    expect(r.renders).toBe(before + 1);
    v.setQuality({ shadows: true, pixelRatio: 4 });
    expect(settings(v)).toMatchObject({ pixelRatio: 2, shadows: true, cast: true });
    expect(v.qualitySettings.preset).toBe('low');
    v.setQuality({ preset: 'high', lodScale: 0.5 });
    expect(v.qualitySettings).toEqual({ preset: 'high', shadows: true, shadowMapSize: 2048, pixelRatio: 2, anisotropy: 0, lodScale: 0.5 });
    expect(v.loads.lodScale).toBe(0.5);
    v.dispose();
  });

  it('anisotropy filters the textures in the scene (capped at the GPU maximum), and those of models added later', () => {
    const v = new FlowView({ container: box(), source: sim(), autoplay: false });
    const tex = new Texture();
    v.scene.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial({ map: tex })));
    expect(tex.anisotropy).toBe(1);
    v.setQuality({ anisotropy: 16 });
    expect(tex.anisotropy).toBe(8);
    const later = new Texture();
    v.loads.object.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial({ map: later })));
    v.seek(1);
    expect(later.anisotropy).toBe(8);
    v.dispose();
  });

  it('bad settings say what is wrong; unknown keys warn', () => {
    const v = new FlowView({ container: box(), source: sim(), autoplay: false });
    expect(() => v.setQuality('ultra' as never)).toThrow(/preset cannot be "ultra"/);
    expect(() => v.setQuality({ shadowMapSize: 0 })).toThrow(/shadowMapSize cannot be 0/);
    expect(() => v.setQuality({ pixelRatio: Number.NaN })).toThrow(/pixelRatio cannot be NaN/);
    expect(() => v.setQuality({ shadows: 'yes' as never })).toThrow(/shadows cannot be "yes"/);
    expect(() => v.setQuality(null as never)).toThrow(TypeError);
    expect(() => new FlowView({ container: box(), source: sim(), qualityOptions: { anisotropy: -1 } })).toThrow(/anisotropy cannot be -1/);
    expect(() => new FlowView({ container: box(), source: sim(), onContextLost: 5 as never })).toThrow(/onContextLost must be a function/);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    v.setQuality({ shadow: false } as never);
    expect(warn.mock.calls.flat().join(' ')).toMatch(/unknown option "shadow".*did you mean "shadows"/);
    warn.mockRestore();
    v.dispose();
    expect(() => v.setQuality('low')).toThrow(/disposed/);
  });

  it('number settings have bounds; the shadow map is a power of two, drawn at most at the GPU maximum (round 17)', () => {
    const v = new FlowView({ container: box(), source: sim(), autoplay: false });
    const r = lastRenderer();
    expect(() => v.setQuality({ pixelRatio: 1e-9 })).toThrow(/pixelRatio must be from 0\.25 to 4, got 1e-9/);
    expect(() => v.setQuality({ pixelRatio: 8 })).toThrow(/pixelRatio must be from 0\.25 to 4/);
    expect(() => v.setQuality({ shadowMapSize: 32768 })).toThrow(/shadowMapSize must be a power of two from 256 to 8192, got 32768/);
    expect(() => v.setQuality({ shadowMapSize: 1000 })).toThrow(/power of two/);
    expect(() => v.setQuality({ shadowMapSize: 128 })).toThrow(/power of two from 256/);
    expect(() => v.setQuality({ anisotropy: 64 })).toThrow(/anisotropy must be from 0 to 16/);
    expect(() => v.setQuality({ lodScale: 1e-6 })).toThrow(/lodScale must be from 0\.05 to 20/);
    expect(v.qualitySettings.pixelRatio).toBe(2);
    v.setQuality({ pixelRatio: 0.25, shadowMapSize: 8192 });
    expect(r.pixelRatio).toBe(0.25);
    const sun = v.scene.getObjectByName('sun') as unknown as { shadow: { mapSize: { x: number } } };
    expect(sun.shadow.mapSize.x).toBe(8192);
    (r.capabilities as { maxTextureSize?: number }).maxTextureSize = 4096;
    v.setQuality({ shadowMapSize: 8192, pixelRatio: 1 });
    expect([sun.shadow.mapSize.x, v.qualitySettings.shadowMapSize]).toEqual([4096, 8192]);
    v.dispose();
  });
});
