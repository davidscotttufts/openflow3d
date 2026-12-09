// @vitest-environment jsdom
// Argument checks from the fifth regrade (for review by the view's owner):
// FlowView.on, walkKey and openGallery, the walk options, and the Gallery class
// name what is wrong instead of failing later with raw TypeErrors. walkKey
// still returns false for keys it doesn't use: hosts call it on every keydown.
import { Object3D } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Path, Simulation, Sink, Source, Station, vec3 } from '../src/core/index.js';
import { FlowView, Gallery, defaultTheme } from '../src/three/index.js';
import { walkOptions } from '../src/three/walk.js';

function stubRenderer() {
  return {
    domElement: document.createElement('canvas'),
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
const views: FlowView[] = [];
function view(opts: object = {}) {
  const sim = new Simulation({ seed: 3 });
  const sink = new Sink(sim, { id: 'sink' });
  const st = new Station(sim, { id: 'st', position: vec3(5, 0.8, 0), processTime: 3, output: sink });
  const t = sim.track({ id: 't', path: Path.line(vec3(0, 0.8, 0), vec3(5, 0.8, 0)) }).connect(st);
  new Source(sim, { id: 'in', output: t, interval: 4 });
  const container = document.createElement('div');
  document.body.append(container);
  const v = new FlowView({ container, source: sim, renderer: stubRenderer(), autoplay: false, ...opts });
  views.push(v);
  return v;
}
afterEach(() => {
  for (const v of views.splice(0)) v.dispose();
  vi.restoreAllMocks();
});

describe('FlowView argument checks (regrade 5)', () => {
  it('on: an unknown event or a listener that is not a function is named', () => {
    const v = view();
    expect(() => v.on('ridr' as never, () => {})).toThrow(/FlowView\.on: unknown event "ridr" \(events: select, frame, rider, pick\)/);
    expect(() => v.on('toString' as never, () => {})).toThrow(/unknown event "toString"/);
    expect(() => v.on('rider', 5 as never)).toThrow(/FlowView\.on\('rider'\): the listener must be a function, got number/);
    const off = v.on('frame', () => {});
    expect(typeof off).toBe('function');
  });

  it('walkKey: a non-string key is named; any string it does not use returns false and never throws', () => {
    const v = view();
    expect(() => v.walkKey(5 as never, true)).toThrow(/FlowView\.walkKey: key must be a KeyboardEvent\.key string .* got number/);
    expect(() => v.walkKey(null as never, false)).toThrow(/got null/);
    for (const k of ['F5', 'Tab', 'Unidentified', '', 'ß', 'Dead']) {
      expect(v.walkKey(k, true)).toBe(false);
      expect(v.walkKey(k, false)).toBe(false);
    }
    v.setView('walk');
    expect(v.walkKey('Enter', true)).toBe(false);
    expect(v.walkKey('w', true)).toBe(true);
    expect(v.walkKey('w', false)).toBe(true);
  });

  it('openGallery: an asset of an unknown kind, or with a label that is not text, is named; none returns false', () => {
    const v = view();
    expect(() => v.openGallery({ kind: 'bogus', id: 'st', label: 'x' } as never)).toThrow(/FlowView\.openGallery: asset must be \{ kind: 'equipment' \| 'rider' \| 'load'/);
    expect(() => v.openGallery({ kind: 'equipment', id: 'st', label: { a: 1 } } as never)).toThrow(/openGallery: asset must be/);
    expect(v.openGallery(null)).toBe(false);
    expect(v.openGallery()).toBe(false);
  });
});

describe('walk options (regrade 5)', () => {
  it('null is the defaults; a non-object is refused; a misspelt key warns; absurd values are refused', () => {
    expect(walkOptions(null as never)).toEqual(walkOptions());
    expect(() => view({ walk: null })).not.toThrow();
    expect(() => walkOptions(5 as never)).toThrow(/walk must be an object of options/);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(walkOptions({ eyeHight: 1.8 } as never).eyeHeight).toBe(1.6);
    expect(warn.mock.calls.flat().join()).toMatch(/walk: unknown option "eyeHight"/);
    expect(() => walkOptions({ eyeHeight: 1e6 })).toThrow(/walk: eyeHeight must be a finite number from 0\.2 to 10, got 1000000/);
    expect(() => walkOptions({ pace: 500 })).toThrow(/pace must be a finite number from 0\.1 to 20/);
    expect(walkOptions({ eyeHeight: 1.75, pace: 2 })).toMatchObject({ eyeHeight: 1.75, pace: 2 });
  });
});

describe('Gallery options (regrade 5)', () => {
  const text = { close: 'Close', reset: 'Reset', help: 'Drag' };
  it('names a missing object, title, text or theme instead of a raw TypeError', () => {
    expect(() => new Gallery({ object: null, title: 'x', text, theme: defaultTheme, renderer: stubRenderer() } as never)).toThrow(/Gallery: object must be a three\.js Object3D/);
    expect(() => new Gallery({ object: new Object3D(), title: 5, text, theme: defaultTheme, renderer: stubRenderer() } as never)).toThrow(/Gallery: title must be text/);
    expect(() => new Gallery({ object: new Object3D(), title: 'x', theme: defaultTheme, renderer: stubRenderer() } as never)).toThrow(/Gallery: text must be \{ close, reset, help \} strings/);
    expect(() => new Gallery({ object: new Object3D(), title: 'x', text } as never)).toThrow(/Gallery: theme must be a Theme/);
    expect(() => new Gallery(null as never)).toThrow(/Gallery: options must be an object/);
  });
});
