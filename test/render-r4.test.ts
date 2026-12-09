// @vitest-environment jsdom
// Renderer and UI fixes from the fourth regrade: a throwing frame listener, `ceiling`, option kinds,
// embedded KPIs, model clips, USD option typos and durations.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnimationClip, BoxGeometry, Group, InstancedMesh, Mesh, MeshStandardMaterial, NumberKeyframeTrack } from 'three';
import { Path, Simulation, Sink, Source, vec3 } from '../src/core/index.js';
import { FlowView, formatDuration, modelLibrary } from '../src/three/index.js';
import { flattenForExport } from '../src/three/usd.js';
import { serveEmbed } from '../src/embed/scene-side.js';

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

/** A source feeding a conveyor hung from the ceiling, into a sink. */
function hungLine(sim = new Simulation({ seed: 3 })) {
  const sink = new Sink(sim, { id: 'sink' });
  const t = sim.track({ id: 't', path: Path.line(vec3(0, 2, 0), vec3(6, 2, 0)), supports: 'hangers' } as never).connect(sink);
  new Source(sim, { id: 'in', output: t, interval: 1 });
  return sim;
}

const views: FlowView[] = [];
function view(opts: Record<string, unknown> = {}) {
  const container = document.createElement('div');
  document.body.append(container);
  const v = new FlowView({ container, source: (opts.source as Simulation) ?? hungLine(), renderer: stubRenderer(), autoplay: false, ...opts } as never);
  views.push(v);
  return v;
}
afterEach(() => {
  for (const v of views.splice(0)) v.dispose();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

/** Every number in the instance matrices of the scene. */
function matrixNumbers(v: FlowView): number[] {
  const out: number[] = [];
  v.scene.traverse((o) => {
    if (o instanceof InstancedMesh) out.push(...Array.from(o.instanceMatrix.array.slice(0, o.count * 16)));
  });
  return out;
}

describe('FlowView: a frame listener that throws', () => {
  it('does not stop playback: time goes on, the error is reported once, other listeners still run', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const v = view({ speed: 10 });
    let n = 0;
    let others = 0;
    v.on('frame', () => {
      if (++n >= 3) throw new Error('listener boom');
    });
    v.on('frame', () => void others++);
    v.play();
    await new Promise((r) => setTimeout(r, 250));
    const t1 = v.time;
    await new Promise((r) => setTimeout(r, 250));
    expect(v.playing).toBe(true);
    expect(v.time).toBeGreaterThan(t1);
    expect(others).toBeGreaterThan(5);
    // Reported once, not once per frame, and never rethrown into the caller's own pause().
    const reports = error.mock.calls.filter((c) => /FlowView "frame" listener threw/.test(String(c[0])));
    expect(reports.length).toBe(1);
    expect((reports[0]![1] as Error).message).toBe('listener boom');
    expect(() => v.pause()).not.toThrow();
    expect(v.playing).toBe(false);
  }, 20_000);

  it('when the model itself throws during a frame, the view pauses (playing says so) and the error is not swallowed', async () => {
    const v = view();
    const errors: unknown[] = [];
    const onError = (e: ErrorEvent) => {
      errors.push(e.error);
      e.preventDefault();
    };
    window.addEventListener('error', onError);
    vi.spyOn(v.sim, 'advanceTo').mockImplementation(() => {
      throw new Error('model broke');
    });
    v.play();
    await new Promise((r) => setTimeout(r, 100));
    window.removeEventListener('error', onError);
    expect(v.playing).toBe(false);
    expect(errors.map((e) => (e as Error).message)).toContain('model broke');
  });
});

describe('FlowView options', () => {
  it('ceiling must be a height > 0: NaN, Infinity, 0, -3 and "6" throw a RangeError naming it', () => {
    for (const c of [Number.NaN, Infinity, 0, -3, '6'])
      expect(() => view({ ceiling: c }), String(c)).toThrow(/FlowView: ceiling must be a height in metres > 0, got (NaN|Infinity|0|-3|"6")$/);
    const v = view({ ceiling: 8 });
    const nums = matrixNumbers(v);
    expect(nums.length).toBeGreaterThan(0);
    expect(nums.every(Number.isFinite)).toBe(true);
  });

  it('a conveyor above the ceiling warns that it gets no hangers', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    view({ ceiling: 1.5 });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/conveyor "t" is at or above the ceiling \(1\.5 m\)/));
  });

  it('wrong kinds of value throw, naming the option', () => {
    const cases: [string, unknown, RegExp][] = [
      ['describe', 'id', /FlowView: describe must be a function, got "id"/],
      ['colorOf', 5, /FlowView: colorOf must be a function, got 5/],
      ['describeNode', {}, /FlowView: describeNode must be a function, got an object/],
      ['batch', 'yes', /FlowView: batch must be true, false or 'auto', got "yes"/],
      ['keyboard', 'no', /FlowView: keyboard must be true or false, got "no"/],
      ['reducedMotion', 'yes', /FlowView: reducedMotion must be true or false, got "yes"/],
      ['autoplay', 1, /FlowView: autoplay must be true or false, got 1/],
      ['tooltip', 'off', /FlowView: tooltip must be true or false/],
      ['renderers', {}, /FlowView: renderers must be a list of functions \(node, ctx\) => visual \| null, got an object/],
      ['renderers', [5], /FlowView: renderers must be a list of functions/],
      ['models', {}, /FlowView: models must be a ModelLibrary \(from loadModels\) or null, got an object/],
    ];
    for (const [k, value, msg] of cases) expect(() => view({ [k]: value }), k).toThrow(msg);
    // null and undefined still mean "the default".
    expect(() => view({ describe: undefined, colorOf: null, models: null, batch: undefined })).not.toThrow();
  });

  it('an unknown option warns, with the likely one', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    view({ autoplya: true });
    expect(warn).toHaveBeenCalledWith('openflow3d: FlowView: unknown option "autoplya" is ignored (did you mean "autoplay"?)');
  });

  it('setModels with something that is not a model library throws a TypeError', () => {
    const v = view();
    expect(() => v.setModels({ foo: 1 } as never)).toThrow(/FlowView.setModels: models must be a ModelLibrary \(from loadModels\) or null, got an object/);
    expect(() => v.setModels(null)).not.toThrow();
  });

  it('seeking a plain Simulation backward warns instead of doing nothing silently', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const v = view();
    v.seek(30);
    v.seek(5);
    expect(v.time).toBeCloseTo(30, 1);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/seek\(5\) is before the simulation's time \(30\.\d\d s\); a Simulation only runs forward/));
  });
});

describe('formatDuration', () => {
  it('shows NaN, infinite and negative durations as 0 s, as clock() does', () => {
    expect(formatDuration(Number.NaN)).toBe('0 s');
    expect(formatDuration(-5)).toBe('0 s');
    expect(formatDuration(Infinity)).toBe('0 s');
    expect(formatDuration(3725)).toBe('1 h 2 min');
  });
});

describe('serveEmbed: a KPI that throws', () => {
  const posted: { type: string; [k: string]: unknown }[] = [];
  const parent = { postMessage: (m: { type: string }) => posted.push(m) };
  const realParent = Object.getOwnPropertyDescriptor(window, 'parent');
  beforeEach(() => {
    posted.length = 0;
    Object.defineProperty(window, 'parent', { value: parent, configurable: true });
  });
  afterEach(() => {
    if (realParent) Object.defineProperty(window, 'parent', realParent);
  });
  const fromHost = (data: unknown) => window.dispatchEvent(Object.assign(new Event('message'), { data, source: parent }));

  it('keeps the scene playing, posts one error naming the KPI, and sends NaN for it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const v = view({ speed: 10 });
    const stop = serveEmbed(v, {
      title: 'T',
      duration: 600,
      kpis: [
        { name: 'good', value: () => 1 },
        {
          name: 'bad',
          value: () => {
            throw new Error('no such counter');
          },
        },
      ],
    });
    fromHost({ of3d: 1, type: 'subscribe', ms: 0.001 });
    v.play();
    await new Promise((r) => setTimeout(r, 300));
    const t1 = v.time;
    await new Promise((r) => setTimeout(r, 200));
    expect(v.time).toBeGreaterThan(t1);
    const errors = posted.filter((m) => m.type === 'error');
    expect(errors).toEqual([{ of3d: 1, type: 'error', message: 'KPI "bad" failed: no such counter' }]);
    const frame = posted.filter((m) => m.type === 'frame').at(-1)!;
    expect(frame.kpis).toEqual([
      { name: 'good', value: 1 },
      { name: 'bad', value: Number.NaN },
    ]);
    stop();
  }, 20_000);

  it('render without a whole-number id is an error, not a "rendered" answer', async () => {
    const v = view();
    const stop = serveEmbed(v, { title: 'T', duration: 600, kpis: [] });
    fromHost({ of3d: 1, type: 'render', time: 5, id: 'abc' });
    fromHost({ of3d: 1, type: 'render', time: 5 });
    await new Promise((r) => setTimeout(r, 10));
    expect(posted.filter((m) => m.type === 'rendered')).toEqual([]);
    const errors = posted.filter((m) => m.type === 'error');
    expect(errors.length).toBe(2);
    expect(errors[0]!.message).toMatch(/render needs id, a whole number >= 0 to match the answer, got "abc"/);
    expect(errors[1]!.message).toMatch(/got undefined/);
    stop();
  });
});

describe('model clips', () => {
  const figure = (clips: string[]) => {
    const g = new Group();
    g.add(new Mesh(new BoxGeometry(0.5, 1.8, 0.3), new MeshStandardMaterial()));
    g.animations = clips.map((c) => new AnimationClip(c, 1, [new NumberKeyframeTrack('.position[y]', [0, 1], [0, 0])]));
    return g;
  };

  it('a named clip the model lacks throws at load, naming the slot and the clips it has', () => {
    expect(() => modelLibrary({ operator: { src: figure(['Walk', 'Work']), animation: { clip: 'pick' } } })).toThrow(
      'slot "operator": animation clip "pick" is not in the model (its clips: Walk, Work)',
    );
  });

  it('animation on a model with no clips warns (it stays still); a missing state clip warns', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    modelLibrary({ operator: { src: figure([]), animation: { clip: 'pick' } } });
    expect(warn).toHaveBeenCalledWith('openflow3d: slot "operator" has animation set, but its model has no clips; it stays still');
    modelLibrary({ operator: { src: figure(['Work']), animation: { clip: 'Work', states: { idle: 'Idel' } } } });
    expect(warn).toHaveBeenCalledWith('openflow3d: slot "operator": animation clip "Idel" is not in the model (its clips: Work)');
  });
});

describe('exportUSDZ options', () => {
  it('a misspelt option warns with the likely one', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const root = new Group();
    root.add(new Mesh(new BoxGeometry(), new MeshStandardMaterial()));
    flattenForExport(root, { exlude: /heat/ } as never);
    expect(warn).toHaveBeenCalledWith('openflow3d: exportUSDZ: unknown option "exlude" is ignored (did you mean "exclude"?)');
  });
});
