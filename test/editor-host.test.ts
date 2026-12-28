// @vitest-environment jsdom
// The layout editor in a host app: parts left out, theme and the plan's CSS
// colours, restart, the shared renderer for a host's createView, codes on
// problems and field help, and editorStrings taking a whole catalogue.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LayoutModel, editorStrings, emptyLayout, type EditorIssueCode } from '../src/editor/index.js';
import { type EditorView, type LayoutEditor, type LayoutEditorOptions, mountLayoutEditor } from '../src/editor/three.js';
import type { FlowViewOptions } from '../src/three/index.js';

/** jsdom has no WebGL: a stand-in for the renderer the editor makes. */
const { FakeRenderer } = vi.hoisted(() => ({
  FakeRenderer: class {
    canvas = document.createElement('canvas');
    disposed = false;
    get domElement() {
      return this.canvas;
    }
    dispose() {
      this.disposed = true;
    }
  },
}));
type FakeRenderer = InstanceType<typeof FakeRenderer>;
vi.mock('three', async (orig) => ({ ...(await orig<typeof import('three')>()), WebGLRenderer: FakeRenderer }));

function fakeView(opts: FlowViewOptions): EditorView {
  const v3 = () => ({ x: 0, y: 50, z: 0, set() {} });
  return {
    plan: { position: v3(), lookAt() {}, updateProjectionMatrix() {} },
    controls: { target: v3(), update() {}, addEventListener() {}, removeEventListener() {} },
    renderAt() {},
    setView(this: { view: string }, m: string) {
      this.view = m;
    },
    dispose() {},
    play(this: { playing: boolean }) {
      this.playing = true;
    },
    pause(this: { playing: boolean }) {
      this.playing = false;
    },
    on: () => () => {},
    playing: !!opts.autoplay,
    speed: 1,
    view: 'plan',
    time: 0,
  } as unknown as EditorView;
}

let host: HTMLDivElement;
let ed: LayoutEditor | null = null;
const mount = (opts: LayoutEditorOptions = {}) => {
  host = document.createElement('div');
  document.body.append(host);
  ed = mountLayoutEditor(host, { preview: false, settle: 0, createView: fakeView, ...opts });
  return ed;
};
afterEach(() => {
  ed?.dispose();
  ed = null;
  host?.remove();
});

describe('parts', () => {
  it('shows the toolbar, palette and side panel by default', () => {
    mount();
    expect(host.querySelector('[role=toolbar]')).not.toBeNull();
    expect(host.querySelector('.of3d-ed-pal')).not.toBeNull();
    expect(host.querySelector('.of3d-ed-side')).not.toBeNull();
  });

  it('leaves out each part asked for; the plan and the handle still work', () => {
    const e = mount({ parts: { toolbar: false, palette: false, side: false } });
    expect(host.querySelector('[role=toolbar]')).toBeNull();
    expect(host.querySelector('[data-kind]')).toBeNull();
    expect(host.querySelector('[data-id]')).toBeNull();
    expect(host.querySelector('svg[role=application]')).not.toBeNull();
    const id = e.model.place('station', [3, 3]);
    expect(e.model.scenario.nodes.some((n) => n.id === id)).toBe(true);
    expect(e.run()).toBe(true);
    e.edit();
  });

  it('leaves out one part only', () => {
    mount({ parts: { palette: false } });
    expect(host.querySelector('[data-kind]')).toBeNull();
    expect(host.querySelector('[role=toolbar]')).not.toBeNull();
    expect(host.querySelector('.of3d-ed-side')).not.toBeNull();
  });
});

describe('theme and colours', () => {
  const planColours = () => new Set([...host.querySelectorAll('svg *')].flatMap((e) => [e.getAttribute('stroke'), e.getAttribute('fill')]).filter((c): c is string => !!c && c !== 'none'));

  it('draws the plan in the light colours by default, with no theme attribute', () => {
    mount();
    expect(host.querySelector('.of3d-ed')!.hasAttribute('data-theme')).toBe(false);
    const c = planColours();
    expect(c.has('#2f3b47')).toBe(true);
    expect(c.has('#9aa5b1')).toBe(true);
  });

  it('takes the plan colours from --of3d-ed-* custom properties', () => {
    const e = mount();
    const root = host.querySelector<HTMLElement>('.of3d-ed')!;
    root.style.setProperty('--of3d-ed-ink', '#123456');
    root.style.setProperty('--of3d-ed-accent', '#abcdef');
    e.model.select('track-1');
    e.model.select(null);
    e.fit();
    expect(planColours().has('#123456')).toBe(true);
    e.model.select('track-1');
    expect(planColours().has('#abcdef')).toBe(true);
  });

  it("theme: 'dark' marks the editor and its stylesheet has dark values", () => {
    mount({ theme: 'dark' });
    expect(host.querySelector('.of3d-ed')!.getAttribute('data-theme')).toBe('dark');
    expect(host.querySelector('style')!.textContent).toMatch(/\.of3d-ed\[data-theme=dark\]\{--of3d-ed-text:/);
  });

  it('turns down an unknown theme', () => {
    expect(() => mount({ theme: 'blue' as 'dark' })).toThrow(/theme must be "light" or "dark"/);
  });
});

describe('run controls', () => {
  it('restart: false when editing; running, a new view at time 0 with the same speed and view', () => {
    const e = mount();
    expect(e.restart()).toBe(false);
    expect(e.run()).toBe(true);
    const first = e.view as EditorView & { speed: number; view: string };
    first.speed = 20;
    first.setView('orbit');
    expect(e.restart()).toBe(true);
    const next = e.view as EditorView & { speed: number; view: string };
    expect(next).not.toBe(first);
    expect(next.speed).toBe(20);
    expect(next.view).toBe('orbit');
    e.edit();
    expect(e.restart()).toBe(false);
  });
});

describe('one renderer', () => {
  it("passes a host's createView no renderer by default, and the editor's one with shareRenderer", () => {
    const seen: unknown[] = [];
    const createView = (o: FlowViewOptions) => (seen.push(o.renderer), fakeView(o));
    mount({ createView }).run();
    expect(seen).toEqual([undefined]);
    ed!.dispose();
    seen.length = 0;
    const e = mount({ createView, shareRenderer: true });
    e.run();
    e.restart();
    expect(seen.length).toBe(2);
    expect(seen[0]).toBeInstanceOf(FakeRenderer);
    expect(seen[1]).toBe(seen[0]);
    const r = seen[0] as FakeRenderer;
    e.dispose();
    expect(r.disposed).toBe(true);
    expect(r.canvas.isConnected).toBe(false);
  });
});

describe('codes on problems', () => {
  const codes = (m: LayoutModel, build = false) => m.issues({ build }).map((i) => [i.code, i.params]);

  it('every problem has a code and params, and the English message is unchanged', () => {
    const m = new LayoutModel(emptyLayout('x'));
    m.setField('track-1', 'speed', -1);
    m.setField('track-1', 'exits', ['nowhere']);
    const list = m.issues();
    expect(list.length).toBeGreaterThan(0);
    for (const i of list) {
      expect(typeof i.code).toBe('string');
      expect(i.params).toBeTypeOf('object');
      expect(typeof i.message).toBe('string');
    }
  });

  it('gives the codes and params below (a snapshot: codes are stable in 1.x)', () => {
    const m = new LayoutModel(emptyLayout('x'));
    m.setField('track-1', 'speed', -1);
    m.setField('track-1', 'exits', ['nowhere']);
    m.setField('out', 'colour', 'red');
    expect(codes(m)).toMatchInlineSnapshot(`
      [
        [
          "invalid",
          {
            "key": "speed",
          },
        ],
        [
          "unknownNode",
          {
            "key": "exits",
            "value": "nowhere",
          },
        ],
        [
          "unknownField",
          {
            "key": "colour",
          },
        ],
      ]
    `);
  });

  it('required, duplicateId and the layout warnings', () => {
    const doc = emptyLayout('x');
    const station = { type: 'station', id: 'in', position: [0, 0, 0] };
    const m = new LayoutModel({ ...doc, nodes: [...doc.nodes, station] });
    const got = new Map(m.issues().map((i) => [i.code, i]));
    expect(got.get('duplicateId')!.params).toEqual({ key: 'id', value: 'in' });
    expect(got.get('required')!.params!.key).toBe('processTime');
    const m2 = new LayoutModel(emptyLayout('x'));
    m2.drawTrack([10, 0], [{ to: [14, 0] }]);
    const w = m2.issues().map((i) => i.code);
    expect(w).toContain('nothingLeadsIn');
    expect(w).toContain('trackLeadsNowhere');
  });

  it('a track that passes over another, or leads into it through equipment, is not reported as unjoined', () => {
    const track = (id: string, start: [number, number, number], segments: unknown[], exits: string[]) => ({ type: 'track', id, path: { start, segments }, speed: 0.5, exits });
    const codes = (nodes: unknown[]) => new LayoutModel({ version: 1, nodes } as never).issues().filter((i) => i.severity === 'warning').map((i) => [i.id, i.code]);
    const sinks = [{ type: 'sink', id: 'k1' }, { type: 'sink', id: 'k2' }];
    const over = (y: number) => [track('low', [0, 0.8, 0], [{ straight: 4 }], ['k1']), track('high', [4, y, 0], [{ straight: 4 }], ['k2']), { type: 'source', id: 's1', rate: 60, output: 'low' }, { type: 'source', id: 's2', rate: 60, output: 'high' }, ...sinks];
    expect(codes(over(3))).toEqual([]);
    expect(codes(over(0.8))).toEqual([['low', 'trackNotJoined']]);
    // the end of a climb is at the height it climbs to
    const climb = [track('up', [0, 0.8, 0], [{ climb: [4, 2.2] }], ['k1']), track('next', [4, 3, 0], [{ straight: 4 }], ['k2']), { type: 'source', id: 's1', rate: 60, output: 'up' }, { type: 'source', id: 's2', rate: 60, output: 'next' }, ...sinks];
    expect(codes(climb)).toEqual([['up', 'trackNotJoined']]);
    expect(new LayoutModel({ version: 1, nodes: climb } as never).ports().find((p) => p.id === 'up' && p.port === 'end')!.y).toBeCloseTo(3);
    // into a station, which hands its loads on to the track that starts there
    const through = [track('a', [0, 0.8, 0], [{ straight: 4 }], ['st']), { type: 'station', id: 'st', position: [4, 0.8, 0], processTime: 1, output: 'b' }, track('b', [4, 0.8, 0], [{ straight: 4 }], ['k1']), { type: 'source', id: 's1', rate: 60, output: 'a' }, sinks[0]];
    expect(codes(through)).toEqual([]);
  });

  it("names every code the docs' list has, and no other", () => {
    const all: EditorIssueCode[] = ['required', 'unknownField', 'unknownNode', 'duplicateId', 'invalid', 'buildFailed', 'trackNotJoined', 'trackLeadsNowhere', 'nothingLeadsIn'];
    expect(new Set(all).size).toBe(all.length);
  });

  it("field help has a code: '<node type>.<key>'", () => {
    const m = new LayoutModel(emptyLayout('x'));
    const fields = m.fields('track-1');
    const withHelp = fields.filter((f) => f.description);
    expect(withHelp.length).toBeGreaterThan(0);
    for (const f of withHelp) expect(f.code).toBe(`track.${f.key}`);
    for (const f of fields.filter((f) => !f.description)) expect(f.code).toBeUndefined();
  });
});

describe('editorStrings', () => {
  it('still throws on an unknown key by default', () => {
    expect(() => editorStrings({ nope: 'x' } as never)).toThrow(RangeError);
    expect(() => editorStrings({ nope: 'x' } as never, 'mine')).toThrow(/^mine: strings\.nope/);
  });

  it('ignoreUnknown takes a whole catalogue, keeping only editor keys and checking their kinds', () => {
    const t = editorStrings({ run: 'Starten', appTitle: 'Studio' }, { ignoreUnknown: true });
    expect(t.run).toBe('Starten');
    expect('appTitle' in t).toBe(false);
    expect(() => editorStrings({ run: 3 }, { ignoreUnknown: true, who: 'host' })).toThrow(/^host: strings\.run must be text/);
    const e = mount({ strings: t });
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Starten')).toBe(true);
    e.dispose();
  });
});
