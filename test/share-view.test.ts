import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlowView } from '../src/three/view.js';
import { attachView } from '../src/share/view.js';
import { World } from './helpers/share-net.js';

/** A stand-in for FlowView with just what attachView uses. */
function fakeView() {
  const v3 = (x = 0, y = 0, z = 0) => ({ x, y, z, set(a: number, b: number, c: number) { this.x = a; this.y = b; this.z = c; } });
  const frame = new Set<() => void>();
  const controls = Object.assign(new EventTarget(), { target: v3(), update: () => {} });
  const calls: string[] = [];
  const view = {
    time: 0,
    playing: false,
    speedValue: 1,
    get speed() {
      return this.speedValue;
    },
    set speed(s: number) {
      this.speedValue = s;
      for (const f of frame) f(); // FlowView tells listeners
    },
    sim: { dt: 0.05 },
    view: 'orbit' as string,
    heat: null as string | null,
    selected: null as { id: number } | null,
    rider: null as { id: string } | null,
    markers: null as null | ((sim: unknown) => readonly { text: string; color?: number }[]),
    perspective: { position: v3(10, 10, 10) },
    plan: { position: v3(0, 50, 0), zoom: 1, updateProjectionMatrix: () => {} },
    controls,
    calls,
    seek(t: number) {
      calls.push(`seek ${t.toFixed(2)}`);
      this.time = t;
    },
    play() {
      this.playing = true;
      calls.push('play');
      for (const f of frame) f();
    },
    pause() {
      this.playing = false;
      calls.push('pause');
      for (const f of frame) f();
    },
    setView(m: string) {
      this.view = m;
    },
    setHeat(h: string | null) {
      this.heat = h;
    },
    select(id: number | null) {
      this.selected = id === null ? null : { id };
    },
    selectRider(id: string | null) {
      this.rider = id === null ? null : { id };
    },
    setMarkers(fn: null | ((sim: unknown) => readonly { text: string; color?: number }[])) {
      this.markers = fn;
    },
    on(_e: 'frame', fn: () => void) {
      frame.add(fn);
      return () => frame.delete(fn);
    },
    /** One animation frame: time moves on at the view's speed, then listeners run. */
    tick(ms: number) {
      if (this.playing) this.time += (ms / 1000) * this.speedValue;
      for (const f of frame) f();
    },
  };
  return view;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance', 'setInterval', 'clearInterval'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('attachView', () => {
  it('a late joiner seeks to the shared time and plays at the shared speed, then stays within tolerance', () => {
    const w = new World();
    const a = w.join('a', { start: { speed: 8, playing: true } });
    w.advance(10_000);
    const b = w.join('b', { offset: 999 });
    w.advance(2500);
    const view = fakeView();
    const detach = attachView(b, view as unknown as FlowView);
    expect(view.calls[0]).toMatch(/^seek /);
    expect(view.playing).toBe(true);
    expect(Math.abs(view.time - a.time())).toBeLessThan(0.05);
    // The view runs 10% slow (a busy machine): the clock check speeds it up, no further seeks.
    for (let i = 0; i < 200; i++) {
      w.advance(16);
      vi.advanceTimersByTime(16);
      view.tick(16 * 0.9);
    }
    expect(view.calls.filter((c: string) => c.startsWith('seek')).length).toBe(1);
    expect(Math.abs(view.time - a.time())).toBeLessThan(8 * 0.1);
    expect(view.speed).toBeGreaterThan(8);
    detach();
    expect(view.speed).toBe(8); // left at the shared speed
    a.close();
    b.close();
  });

  it("the view's own play and speed buttons become shared commands; refused ones are undone", () => {
    const w = new World();
    const a = w.join('a');
    const b = w.join('b');
    w.advance(3000);
    const view = fakeView();
    const detach = attachView(b, view as unknown as FlowView);
    view.playing = true; // the user pressed play on the view
    view.tick(16);
    w.advance(100);
    expect(a.clock.playing).toBe(true);
    view.speed = 4;
    w.advance(100);
    expect(a.clock.speed).toBe(4);
    // Presenter mode: b may not control; its play button is undone.
    a.present();
    a.pause();
    w.advance(100);
    vi.advanceTimersByTime(100);
    expect(view.playing).toBe(false);
    view.playing = true;
    view.tick(16);
    expect(view.playing).toBe(false);
    expect(a.clock.playing).toBe(false);
    detach();
    a.close();
    b.close();
  });

  it('follows the presenter look, stops following when the user moves the camera, and draws the others as markers', () => {
    const w = new World();
    const a = w.join('a', { name: 'Ana', color: '#112233' });
    const b = w.join('b');
    w.advance(3000);
    const view = fakeView();
    const detach = attachView(b, view as unknown as FlowView, { glide: 0 });
    a.present();
    a.setLook({ view: 'orbit', camera: { position: [5, 6, 7], target: [1, 0, 2] }, heat: 'utilisation', selected: 3 });
    w.advance(300);
    expect(view.heat).toBe('utilisation');
    expect(view.selected).toEqual({ id: 3 });
    expect([view.perspective.position.x, view.perspective.position.y, view.perspective.position.z]).toEqual([5, 6, 7]);
    expect(view.controls.target.x).toBe(1);
    const marks = view.markers!({});
    expect(marks).toEqual([{ at: { x: 1, y: 0, z: 2 }, text: 'Ana (presenting)', color: 0x112233 }]);
    // The user drags the camera: no longer following.
    view.controls.dispatchEvent(new Event('start'));
    expect(b.following).toBe(false);
    a.setLook({ heat: 'congestion' });
    w.advance(300);
    expect(view.heat).toBe('utilisation');
    b.follow();
    expect(view.heat).toBe('congestion');
    // What b sees goes into its presence (for a's markers).
    view.perspective.position.set(9, 9, 9);
    view.controls.target.set(4, 0, 4);
    vi.advanceTimersByTime(200);
    view.tick(16);
    w.advance(400);
    expect(a.peers.find((p) => p.id === 'b')?.target).toEqual([4, 0, 4]);
    detach();
    expect(view.markers).toBeNull();
    a.close();
    b.close();
  });

  it('names the problem with bad arguments', () => {
    const w = new World();
    const a = w.join('a');
    const view = fakeView() as unknown as FlowView;
    expect(() => attachView({} as never, view)).toThrow(/session must be a ShareSession/);
    expect(() => attachView(a, {} as never)).toThrow(/view must be a FlowView/);
    expect(() => attachView(a, view, { glid: 1 } as never)).toThrow(/unknown option "glid"/);
    expect(() => attachView(a, view, { checkMs: 1 })).toThrow(/checkMs must be a number from 10/);
    expect(() => attachView(a, view, { labels: {} as never })).toThrow(/labels must be/);
    a.close();
  });
});
