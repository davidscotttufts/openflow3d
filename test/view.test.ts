// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InstancedMesh, Vector3 } from 'three';
import { Crew, Fleet, LoopSorter, Path, Simulation, Sink, Source, Station, StorageAisle, Timeline, vec3 } from '../src/core/index.js';
import { FlowView, defaultDescribeNode, defaultStrings, formatDuration } from '../src/three/index.js';

/** A renderer that draws nothing: enough for FlowView in jsdom (no WebGL there). */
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
function view(opts: Partial<ConstructorParameters<typeof FlowView>[0]> = {}) {
  const container = document.createElement('div');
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
afterEach(() => {
  for (const v of views.splice(0)) v.dispose();
  document.body.innerHTML = '';
});

const key = (v: FlowView, k: string) => v.renderer.domElement.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
const flush = () => new Promise((r) => queueMicrotask(() => r(undefined)));

/** Every instanced buffer of the load layer, for exact comparison. */
function loadBuffers(v: FlowView): number[][] {
  const out: number[][] = [];
  v.loads.object.traverse((o) => {
    if (o instanceof InstancedMesh) {
      out.push([o.count], Array.from(o.instanceMatrix.array.slice(0, o.count * 16)));
      if (o.instanceColor) out.push(Array.from(o.instanceColor.array.slice(0, o.count * 3)));
    }
  });
  return out;
}

describe('FlowView (stub renderer)', () => {
  it('keyboard: play/pause, speed, seek, views, heat, summary', async () => {
    const { v } = view();
    const canvas = v.renderer.domElement;
    expect(canvas.getAttribute('role')).toBe('application');
    expect(canvas.tabIndex).toBe(0);
    expect(canvas.getAttribute('aria-label')).toBe(defaultStrings.canvasLabel);
    const help = document.getElementById(canvas.getAttribute('aria-describedby')!)!;
    expect(help.textContent).toBe(defaultStrings.keyboardHelp);

    key(v, ' ');
    expect(v.playing).toBe(true);
    key(v, 'k');
    expect(v.playing).toBe(false);
    key(v, '+');
    expect(v.speed).toBe(2);
    key(v, '-');
    expect(v.speed).toBe(1);
    key(v, '.');
    expect(v.time).toBeCloseTo(10);
    key(v, '2');
    expect(v.view).toBe('plan');
    key(v, '1');
    expect(v.view).toBe('orbit');
    key(v, 'h');
    expect(v.heat).toBe('congestion');
    key(v, 'h');
    expect(v.heat).toBe('utilisation');
    key(v, 'h');
    expect(v.heat).toBe(null);
    key(v, 'n');
    expect(v.selected).not.toBeNull();
    key(v, 'Escape');
    expect(v.selected).toBeNull();
    key(v, 's');
    await flush();
    const live = [...document.querySelectorAll('[aria-live="polite"]')].map((e) => e.textContent);
    expect(live.join(' ')).toMatch(/^Time 00:00:10\. Paused\. \d+ loads? in the system\.$/);
  });

  it('summary() reads time, state, loads, selection', () => {
    const { v } = view();
    v.seek(30);
    expect(v.summary()).toMatch(/^Time 00:00:30\. Paused\. \d+ loads? in the system\.$/);
    const id = [...v.sim.loads][0]!.id;
    v.select(id);
    expect(v.summary()).toContain(`Selected: load #${id}, at `);
  });

  it('heat legend shows for a heat map and hides without one', () => {
    const { v, container } = view({ heat: 'congestion' });
    const legend = container.querySelector('.of3d-heat-legend') as HTMLElement;
    expect(legend.style.display).toBe('block');
    expect(legend.textContent).toContain(defaultStrings.heatCongestion);
    v.setHeat('utilisation');
    expect(legend.textContent).toContain(defaultStrings.heatUtilisation);
    v.setHeat(null);
    expect(legend.style.display).toBe('none');
  });

  it('markers and bottleneck callouts are drawn as hidden-from-AT overlays', () => {
    const { v, container } = view({ bottlenecks: { threshold: 0, max: 2 } });
    v.seek(120);
    const callouts = [...container.querySelectorAll('.of3d-bottleneck')] as HTMLElement[];
    expect(callouts.length).toBeGreaterThan(0);
    expect(callouts.every((c) => c.getAttribute('aria-hidden') === 'true')).toBe(true);
    expect(v.bottlenecks.length).toBeLessThanOrEqual(2);
    v.setMarkers(() => [{ at: { x: 1, y: 1, z: 0 }, text: 'A' }, { at: { x: 2, y: 1, z: 0 }, text: 'B', color: 0xff0000 }]);
    const markers = [...container.querySelectorAll('.of3d-marker')] as HTMLElement[];
    expect(markers.map((m) => m.textContent)).toEqual(['A', 'B']);
    expect(markers.every((m) => m.style.display === 'block' && m.getAttribute('aria-hidden') === 'true')).toBe(true);
    v.setMarkers(null);
    expect(markers.every((m) => m.style.display === 'none')).toBe(true);
    v.setBottlenecks(false);
    expect(callouts.every((c) => c.style.display === 'none')).toBe(true);
  });

  it('dispose removes every overlay and listener; a disposed view ignores play', () => {
    const { v, container } = view({ stats: true, bottlenecks: true });
    v.setMarkers(() => [{ at: { x: 0, y: 0, z: 0 }, text: 'x' }]);
    const canvas = v.renderer.domElement;
    v.dispose();
    // The canvas belongs to the caller's renderer: it stays; everything the view added goes.
    expect([...container.children]).toEqual([canvas]);
    v.play();
    expect(v.playing).toBe(false);
    key(v, ' ');
    expect(v.playing).toBe(false);
    v.dispose(); // twice is fine
  });

  it('seek is deterministic: t=900 directly equals 300 → 1200 → 900', () => {
    const a = view({ source: new Timeline((sim) => build(sim), { seed: 7 }) }).v;
    const b = view({ source: new Timeline((sim) => build(sim), { seed: 7 }) }).v;
    a.seek(900);
    b.seek(300);
    b.seek(1200);
    b.seek(900);
    expect(b.time).toBeCloseTo(a.time, 9);
    const ba = loadBuffers(a);
    expect(ba[0]![0]).toBeGreaterThan(0);
    expect(loadBuffers(b)).toEqual(ba);
    expect(b.summary()).toBe(a.summary());
  }, 60_000);
});

describe('FlowView after dispose, and on a warmed-up simulation', () => {
  it('seek, renderAt, select, setView, setHeat, frameAll and setModels throw a clear error after dispose', () => {
    const { v } = view();
    v.dispose();
    for (const [name, call] of [
      ['seek', () => v.seek(10)],
      ['renderAt', () => v.renderAt(10)],
      ['select', () => v.select(null)],
      ['setView', () => v.setView('plan')],
      ['setHeat', () => v.setHeat(null)],
      ['frameAll', () => v.frameAll()],
      ['setModels', () => v.setModels(null)],
    ] as const)
      expect(call, name).toThrow(new RegExp(`^FlowView\\.${name}: the view has been disposed; make a new FlowView$`));
    v.pause(); // harmless: no throw
    expect(v.playing).toBe(false);
  });

  it('strings: a wrong kind of entry fails at construction with the key name', () => {
    expect(() => view({ strings: { loadsInSystem: 'x' as never } })).toThrow(/FlowView strings: strings\.loadsInSystem must be a function/);
  });

  // The view starts its Monitor when it is built; on a Simulation that has already run, the
  // first samples must not count the run before the view as busy time in the first window.
  it('a view built on a simulation that has already run shows true utilisation, not ~100%', () => {
    const sim = new Simulation({ seed: 1 });
    const k = new Sink(sim, { id: 'k' });
    const st = new Station(sim, { id: 'st', position: vec3(0, 0.8, 0), processTime: 10, output: k });
    new Source(sim, { id: 'src', output: st, interval: 40 }); // st is 25% busy
    // Stop where st is idle (busy 1000–1010, idle to 1040): from 1000 it really is 100% busy for the first 5 s.
    sim.run(1015);
    const { v } = view({ source: sim, bottlenecks: { threshold: 0.5 }, heat: 'utilisation' });
    v.seek(sim.time + 5.02);
    expect(v.bottlenecks).toEqual([]);
    v.seek(sim.time + 300);
    expect(v.bottlenecks).toEqual([]);
  });
});

describe('FlowView input validation', () => {
  it('speed must be finite and >= 0', () => {
    const { v } = view();
    expect(() => (v.speed = Number.NaN)).toThrow(RangeError);
    expect(() => (v.speed = -5)).toThrow(RangeError);
    expect(() => (v.speed = Infinity)).toThrow(RangeError);
    v.speed = 0;
    expect(v.speed).toBe(0);
    expect(() => view({ speed: Number.NaN })).toThrow(/speed must be a finite number >= 0/);
  });

  it('setView, setHeat, heat and lighting options reject unknown values', () => {
    const { v } = view();
    expect(() => v.setView('weird' as never)).toThrow(/view must be one of orbit, plan, ride/);
    expect(v.view).toBe('orbit');
    expect(() => v.setHeat('bogus' as never)).toThrow(/heat must be null or one of congestion, utilisation/);
    expect(v.heat).toBe(null);
    expect(() => view({ heat: 'bogus' as never })).toThrow(RangeError);
    expect(() => view({ lighting: 'neon' as never })).toThrow(/lighting must be one of daylight, studio, warehouse, flat/);
  });

  it('seek and renderAt reject non-finite times; negative means 0', () => {
    const { v } = view();
    expect(() => v.seek(Number.NaN)).toThrow(RangeError);
    expect(() => v.seek(Infinity)).toThrow(RangeError);
    expect(() => v.renderAt(Number.NaN)).toThrow(RangeError);
    const tl = view({ source: new Timeline((sim) => build(sim)) }).v;
    tl.seek(20);
    tl.seek(-5);
    expect(tl.time).toBe(0);
  });

  it('seek(1e12) stops at maxSeekSteps instead of hanging', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { v } = view({ maxSeekSteps: 1000 });
    const t0 = performance.now();
    v.seek(1e12);
    expect(v.time).toBeCloseTo(1000 * v.sim.dt, 6);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/maxSeekSteps/));
    const tl = view({ source: new Timeline((sim) => build(sim)), maxSeekSteps: 500 }).v;
    tl.renderAt(1e12);
    expect(tl.time).toBeCloseTo(500 * tl.sim.dt, 6);
    expect(performance.now() - t0).toBeLessThan(5000);
    warn.mockRestore();
  });
});

describe('FlowView option checks (round 3)', () => {
  it('a missing or wrong source, or no container, is a clear TypeError', () => {
    const container = document.createElement('div');
    expect(() => new FlowView({ container, renderer: stubRenderer(), autoplay: false } as never)).toThrow(/FlowView: source must be a Simulation or a Timeline, got nothing \(is the source option missing\?\)/);
    expect(() => new FlowView({ container, source: {} as never, renderer: stubRenderer(), autoplay: false })).toThrow(/source must be a Simulation or a Timeline, got another object/);
    expect(() => new FlowView({ container: null as never, source: new Simulation(), renderer: stubRenderer(), autoplay: false })).toThrow(/FlowView: container must be an HTML element to draw in, got null/);
  });

  it('quality, maxStepsPerFrame, maxSeekSteps and startAt are checked', () => {
    expect(() => view({ quality: 'hgh' as 'high' })).toThrow(/FlowView: quality must be one of auto, high, low, got "hgh"/);
    expect(() => view({ maxStepsPerFrame: -1 })).toThrow(/FlowView: maxStepsPerFrame must be a whole number >= 1, got -1/);
    expect(() => view({ maxStepsPerFrame: Number.NaN })).toThrow(/maxStepsPerFrame must be a whole number >= 1, got NaN/);
    expect(() => view({ maxSeekSteps: 0 })).toThrow(/FlowView: maxSeekSteps must be a whole number >= 1, got 0/);
    expect(() => view({ startAt: Number.NaN })).toThrow(/FlowView: startAt must be a finite number of seconds >= 0, got NaN/);
    expect(() => view({ startAt: '100' as unknown as number })).toThrow(/startAt must be a finite number of seconds >= 0, got "100"/);
    expect(view({ quality: 'low', maxStepsPerFrame: 10, startAt: 5 }).v.quality).toBe('low');
  });

  it('setCamera rejects a NaN or missing position or target and leaves the camera alone', () => {
    const { v } = view();
    const before = v.perspective.position.clone();
    expect(() => v.setCamera({ x: Number.NaN, y: 0, z: 0 }, { x: 0, y: 0, z: 0 })).toThrow(/FlowView.setCamera: position must be \{ x, y, z \} with finite numbers, got \{ x: NaN, y: 0, z: 0 \}/);
    expect(() => v.setCamera(undefined as never, { x: 0, y: 0, z: 0 })).toThrow(/position must be \{ x, y, z \}/);
    expect(() => v.setCamera({ x: 1, y: 2, z: 3 }, { x: 0, y: Infinity, z: 0 })).toThrow(/target must be \{ x, y, z \}/);
    expect(v.perspective.position.equals(before)).toBe(true);
    v.setCamera({ x: 1, y: 2, z: 3 }, { x: 0, y: 0, z: 0 });
    expect(v.perspective.position.distanceTo({ x: 1, y: 2, z: 3 } as never)).toBeLessThan(1e-9);
  });

  it('setBottlenecks takes a boolean or { threshold 0–1, max >= 0 }', () => {
    const { v } = view();
    expect(() => v.setBottlenecks('yes' as never)).toThrow(/FlowView.setBottlenecks: expected true, false or \{ threshold, max \}, got "yes"/);
    expect(() => v.setBottlenecks(null as never)).toThrow(/got null/);
    expect(() => v.setBottlenecks({ threshold: Number.NaN })).toThrow(/threshold must be a number from 0 to 1, got NaN/);
    expect(() => v.setBottlenecks({ threshold: 85 })).toThrow(/threshold must be a number from 0 to 1, got 85/);
    expect(() => v.setBottlenecks({ max: -3 })).toThrow(/max must be a whole number >= 0, got -3/);
    expect(() => view({ bottlenecks: 'yes' as never })).toThrow(/setBottlenecks/);
    v.setBottlenecks({ threshold: 0.5, max: 2 });
    v.setBottlenecks(false);
  });
});

describe('FlowView text (i18n)', () => {
  it('default load label and tooltips come from strings', () => {
    const strings = {
      loadAt: (h: string) => `bei ${h}`,
      loadTo: (d: string) => `nach ${d}`,
      loadInSystem: (d: string) => `im System ${d}`,
      duration: (s: number) => `${Math.round(s)} Sek.`,
      nodeStation: (id: string, busy: number) => `${id} · Station · ${busy}% belegt`,
    };
    const { v } = view({ strings });
    v.seek(30);
    const load = [...v.sim.loads].find((l) => l.holder)!;
    v.select(load.id);
    expect(v.summary()).toMatch(/bei \w+, .*im System \d+ Sek\./);
    expect(v.strings.loadAt('x')).toBe('bei x');
    expect(defaultDescribeNode(v.sim.node('st'), v.sim, v.strings)).toMatch(/^st · Station · \d+% belegt$/);
    // English defaults unchanged.
    expect(formatDuration(75)).toBe('1 min 15 s');
    expect(defaultDescribeNode(v.sim.node('st'), v.sim)).toMatch(/^st · station\nbusy \d+% · \d+\/\d+ here\nopen$/);
    expect(formatDuration(75, { ...defaultStrings, ...strings })).toBe('75 Sek.');
  });

  it('canvas label and keyboard help are translatable; keyboard: false gives a plain image', () => {
    const { v } = view({ strings: { canvasLabel: 'Simulationsansicht', keyboardHelp: 'Leertaste: Start/Pause' } });
    const c = v.renderer.domElement;
    expect(c.getAttribute('aria-label')).toBe('Simulationsansicht');
    expect(document.getElementById(c.getAttribute('aria-describedby')!)!.textContent).toBe('Leertaste: Start/Pause');
    const quiet = view({ keyboard: false }).v.renderer.domElement;
    expect(quiet.getAttribute('role')).toBe('img');
    expect(quiet.tabIndex).toBe(-1);
  });
});

describe('FlowView walk view', () => {
  /**
   * Runs queued animation frames 1/60 s apart, on a clock the test owns from the start.
   * performance.now() must be mocked before the view exists: the walk loop stamps its start
   * with it when a key goes down, and a real clock there (ahead of this one by however long
   * the view took to build) made the first frame's dt negative under load, so the walker
   * stepped backwards and the walk sometimes fell short.
   */
  function frames() {
    let q: FrameRequestCallback[] = [];
    let now = 1000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => (q.push(f), q.length));
    vi.stubGlobal('cancelAnimationFrame', () => {});
    return (n: number) => {
      for (let i = 0; i < n; i++) {
        const run = q;
        q = [];
        now += 1000 / 60;
        for (const f of run) f(now);
      }
    };
  }
  afterEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.restoreAllMocks());

  it('4 walks at eye height; keys walk while paused and stop at equipment; 1 goes back to orbit', async () => {
    const run = frames();
    const { v } = view();
    key(v, '4');
    expect(v.view).toBe('walk');
    expect(v.camera.position.y).toBeCloseTo(1.6);
    await flush();
    expect(document.body.textContent).toContain('Walk view');
    expect(v.walkTo({ x: 2, z: 3 }, -Math.PI / 2)).toBe(true); // facing -z, towards the track at z 0
    const z0 = v.walker.z;
    key(v, 'ArrowUp');
    run(30);
    expect(v.walker.z).toBeLessThan(z0 - 0.5);
    expect(v.camera.position.z).toBeCloseTo(v.walker.z);
    run(400);
    // The track (a belt at 0.8 m) stops the walker short of z 0.
    expect(v.walker.z).toBeGreaterThan(0.2);
    v.renderer.domElement.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowUp' }));
    run(5);
    const z1 = v.walker.z;
    run(5);
    expect(v.walker.z).toBe(z1);
    key(v, 'Shift');
    v.renderer.domElement.dispatchEvent(new Event('blur'));
    key(v, '1');
    expect(v.view).toBe('orbit');
    expect(v.controls.enabled).toBe(true);
  });

  it('s walks back in the walk view instead of reading the summary; walk options are checked', () => {
    frames();
    const { v } = view({ walk: { eyeHeight: 1.75 } });
    v.walkTo({ x: 2, z: 3 }, 0);
    expect(v.camera.position.y).toBeCloseTo(1.75);
    key(v, 's');
    expect([...document.querySelectorAll('[aria-live="polite"]')].map((e) => e.textContent).join('')).toBe('');
    expect(() => view({ walk: { pace: -1 } })).toThrow(/pace/);
    expect(() => v.walkTo({ x: Number.NaN, z: 0 })).toThrow(/walkTo/);
    expect(v.walkWorld.size).toBeGreaterThan(0);
    // walkKey drives the walk for pages that handle keys themselves.
    const x0 = v.walker.x;
    expect(v.walkKey('w', true)).toBe(true);
    expect(v.walkKey('x', true)).toBe(false);
    v.walkKey('w', false);
    v.setView('orbit');
    expect(v.walkKey('w', true)).toBe(false);
    expect(v.walker.x).toBe(x0);
  });
});

describe('FlowView riders: ride along with people, vehicles and machines', () => {
  function riderView() {
    const sim = new Simulation({ seed: 3 });
    build(sim);
    new Fleet(sim, { id: 'fl', kind: 'forklift', waypoints: { a: vec3(0, 0, 6), b: vec3(10, 0, 6) }, lanes: [['a', 'b']], vehicles: 2 });
    const crew = new Crew(sim, { id: 'crew', home: vec3(2, 0, -4), size: 1, speed: 1 });
    crew.request({ at: vec3(8, 0, -4), work: 100 });
    return view({ source: sim });
  }

  it('lists the riders, selects one (clearing the load), rides it at eye height and hides its body', () => {
    const { v } = riderView();
    const ids = v.riders.map((r) => r.id);
    expect(ids).toEqual(expect.arrayContaining(['fl/vehicle/0', 'fl/vehicle/1', 'crew/member/0', 'st/operator']));
    expect(v.riders.find((r) => r.id === 'fl/vehicle/1')!.label).toBe('Forklift 2 (fl)');
    const seen: (string | null)[] = [];
    v.on('rider', (r) => seen.push(r?.id ?? null));
    v.select([...v.sim.loads][0]?.id ?? null);
    v.ride('fl/vehicle/0');
    expect(v.selected).toBeNull();
    expect(v.view).toBe('ride');
    v.renderAt(1);
    expect(v.camera.position.y).toBeCloseTo(1.9, 1); // a forklift driver's eyes
    v.selectRider('crew/member/0');
    v.renderAt(5);
    // The person walks from x 2 towards x 8 along z -4; the camera is at their eyes, looking +x.
    expect(v.camera.position.z).toBeCloseTo(-4, 0);
    expect(v.camera.position.y).toBeGreaterThan(1);
    const dir = v.camera.getWorldDirection(new Vector3());
    expect(dir.x).toBeGreaterThan(0.8);
    expect(seen).toEqual(['fl/vehicle/0', 'crew/member/0']);
    // Selecting a load clears the rider and its ride.
    v.select(null);
    expect(v.rider).toBeNull();
    expect(v.view).toBe('orbit');
    expect(seen.at(-1)).toBeNull();
  });

  it('a paused seek brings the ride camera along (riding a person, or a load), and leaves an unfollowed orbit camera alone', () => {
    const tl = new Timeline(
      (sim) => {
        const crew = new Crew(sim, { id: 'crew', home: vec3(2, 0, -4), size: 1, speed: 1 });
        crew.request({ at: vec3(8, 0, -4), work: 100 });
        const sink = new Sink(sim, { id: 'k' });
        const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 4), vec3(40, 0.8, 4)), speed: 1 }).connect(sink);
        new Source(sim, { id: 'in', output: t, interval: 1000 });
      },
      { seed: 1 },
    );
    const { v } = view({ source: tl });
    // Nothing followed or ridden: a paused seek doesn't move the orbit camera.
    v.renderAt(1);
    const still = v.camera.position.clone();
    v.seek(6);
    expect(v.camera.position.distanceTo(still)).toBe(0);
    // Riding the person walking from x 2 to x 8: seek(8) alone (no renderAt) moves the camera with them.
    v.ride('crew/member/0');
    v.renderAt(1);
    const x1 = v.camera.position.x;
    v.seek(8);
    expect(v.camera.position.x).toBeGreaterThan(x1 + 3);
    // Riding a load on a 1 m/s belt: seek(20) moves the camera about 18 m along.
    v.renderAt(2);
    v.select([...v.sim.loads][0]!.id);
    v.setView('ride');
    v.renderAt(2);
    const x2 = v.camera.position.x;
    v.seek(20);
    expect(v.camera.position.x - x2).toBeGreaterThan(15);
    // Following the load in orbit: the view's target follows it on a paused seek too.
    v.setView('orbit');
    v.renderAt(20);
    const target = v.controls.target.x;
    v.seek(25);
    expect(v.controls.target.x - target).toBeGreaterThan(4);
  });

  it('a station operator can be ridden; unknown ids are a clear error', () => {
    const { v } = riderView();
    v.ride('st/operator');
    v.renderAt(1);
    expect(v.view).toBe('ride');
    expect(v.camera.position.x).toBeLessThan(6); // standing beside the station at x 5, facing it
    expect(() => v.selectRider('nope')).toThrow(/no rider "nope"/);
    v.setView('orbit');
    expect(v.rider?.id).toBe('st/operator');
  });
});

describe('FlowView walk world', () => {
  it('a storage aisle (racks, lifts and aisle) and a sorter loop are in the way of the walk view', () => {
    const sim = new Simulation({ seed: 1 });
    build(sim);
    const a = new StorageAisle(sim, { id: 'a', position: vec3(20, 0, 0), yaw: Math.PI / 2, levels: 4, bays: 10 });
    new LoopSorter(sim, { id: 'so', path: Path.from(vec3(-20, 0.8, 0)).straight(10).arc(2, 180).straight(10).arc(2, 180).build() });
    const { v } = view({ source: sim });
    const w = v.walker;
    // The aisle runs along +z from (20, 0): its racks are 0.5 + 0.65 m either side.
    const mid = a.frontLength + a.rackLength / 2;
    expect(w.free(20, mid, 0)).toBe(false);
    expect(w.free(20 + 1.0, mid, 0)).toBe(false);
    expect(w.free(20 + 2.0, mid, 0)).toBe(true);
    expect(w.free(20, a.frontLength + a.rackLength + 1, 0)).toBe(true);
    // The sorter's straights block; the middle of the oval is clear.
    expect(w.free(-15, 0, 0)).toBe(false);
    expect(w.free(-15, 2, 0) || w.free(-15, -2, 0)).toBe(true);
    expect(w.free(-15, 4, 0) && w.free(-15, -4, 0)).toBe(false);
  });
});

describe('FlowView gallery: one asset on its own', () => {
  const galleryRenderer = () => Object.assign(stubRenderer() as object, { forceContextLoss() {} }) as never;

  it('a click picks equipment; the gallery shows it, closes with Escape, and gives focus back', () => {
    const { v } = view({ galleryRenderer });
    const picks: (string | null)[] = [];
    v.on('pick', (p) => picks.push(p ? `${p.kind}:${p.id}` : null));
    expect(v.picked).toBeNull();
    expect(v.openGallery()).toBe(false);
    expect(v.openGallery({ kind: 'equipment', id: 'st', label: 'st' })).toBe(true);
    expect(v.galleryOpen).toBe(true);
    const dlg = document.querySelector('.of3d-gallery [role="dialog"]')!;
    expect(dlg.textContent).toContain('st');
    expect(dlg.textContent).toContain(defaultStrings.galleryReset);
    dlg.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(v.galleryOpen).toBe(false);
    expect(document.querySelector('.of3d-gallery')).toBeNull();
    // A rider without its own body (no models: instanced vehicles) shows its equipment; a load shows a box.
    expect(v.openGallery({ kind: 'rider', id: 'st/operator', label: 'op' })).toBe(true);
    v.closeGallery();
    v.seek(30);
    const load = [...v.sim.loads][0]!;
    expect(v.openGallery({ kind: 'load', id: String(load.id), label: 'tote' })).toBe(true);
    expect(v.openGallery({ kind: 'equipment', id: 'nope', label: 'x' })).toBe(false);
    expect(v.galleryOpen).toBe(false);
    v.openGallery({ kind: 'equipment', id: 'st', label: 'st' });
    v.dispose();
    expect(document.querySelector('.of3d-gallery')).toBeNull();
    expect(picks).toEqual([]);
  });

  it('selecting a load or a rider in code picks it for the gallery; clearing it clears the pick', () => {
    const { v } = view({ galleryRenderer });
    const picks: (string | null)[] = [];
    v.on('pick', (p) => picks.push(p ? `${p.kind}:${p.id}` : null));
    v.selectRider('st/operator');
    expect(v.picked).toMatchObject({ kind: 'rider', id: 'st/operator' });
    v.seek(30);
    const load = [...v.sim.loads][0]!;
    v.select(load.id);
    expect(v.picked).toMatchObject({ kind: 'load', id: String(load.id) });
    expect(v.openGallery()).toBe(true);
    v.closeGallery();
    v.select(null);
    expect(v.picked).toBeNull();
    expect(picks).toEqual(['rider:st/operator', `load:${load.id}`, null]);
    v.dispose();
  });
});

