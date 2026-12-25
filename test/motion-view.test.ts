// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { InstancedMesh } from 'three';
import { Path, Simulation, Sink, Source, Station, vec3 } from '../src/core/index.js';
import { FlowView, loadMotion, setMotion } from '../src/three/index.js';

/** A renderer that draws nothing: enough for FlowView in jsdom (no WebGL there). */
function stubRenderer() {
  const canvas = document.createElement('canvas');
  return { domElement: canvas, setPixelRatio() {}, setSize() {}, render() {}, dispose() {}, shadowMap: { enabled: false, type: 0 }, info: { render: { calls: 0, triangles: 0 } }, outputColorSpace: '', toneMapping: 0 } as never;
}

/** A belt into a station across a corner, and on to a sink. */
function build(sim: Simulation) {
  const sink = new Sink(sim, { id: 'sink' });
  const out = sim.track({ id: 'out', path: Path.line(vec3(6, 0.8, 1), vec3(9, 0.8, 1)) }).connect(sink);
  const st = new Station(sim, { id: 'st', position: vec3(5, 0.8, 0.5), processTime: 3, output: out });
  const t = sim.track({ id: 't', path: new Path([vec3(0, 0.8, -2), vec3(0, 0.8, 0), vec3(4.4, 0.8, 0)]) }).connect(st);
  new Source(sim, { id: 'in', output: t, interval: () => sim.rng.exp(2) });
}

const views: FlowView[] = [];
function view(opts: Partial<ConstructorParameters<typeof FlowView>[0]> = {}) {
  const container = document.createElement('div');
  document.body.append(container);
  const sim = new Simulation({ seed: 3 });
  build(sim);
  const v = new FlowView({ container, source: sim, renderer: stubRenderer(), autoplay: false, ...opts });
  views.push(v);
  return v;
}
afterEach(() => {
  for (const v of views.splice(0)) v.dispose();
  document.body.innerHTML = '';
});

function loadBuffers(v: FlowView): number[][] {
  const out: number[][] = [];
  v.loads.object.traverse((o) => {
    if (o instanceof InstancedMesh) out.push([o.count], Array.from(o.instanceMatrix.array.slice(0, o.count * 16)));
  });
  return out;
}

describe('setMotion on a FlowView', () => {
  it('off by default; setMotion changes only the drawing, and null draws as before', () => {
    const plain = view();
    const none = view();
    const on = view();
    setMotion(none, null);
    setMotion(on, loadMotion({ chordHeadings: true, easedJoins: true, stationEntry: true }));
    for (const t of [20, 41.3, 60]) {
      for (const v of [plain, none, on]) v.renderAt(t);
      expect(loadBuffers(none)).toEqual(loadBuffers(plain));
      expect(on.sim.time).toBe(plain.sim.time);
      expect(on.sim.loadCount).toBe(plain.sim.loadCount);
    }
    expect(loadBuffers(on)).not.toEqual(loadBuffers(plain));
    setMotion(on, null); // paused: drawn again at once
    expect(loadBuffers(on)).toEqual(loadBuffers(plain));
    expect(on.sim.time).toBe(plain.sim.time);
  });

  it('rejects a motion that is not from loadMotion, and bad loadMotion options', () => {
    const v = view();
    expect(() => setMotion(v, {} as never)).toThrow(/setMotion: motion must be a function from loadMotion\(\.\.\.\) or null, got object/);
    expect(() => setMotion(null as never, null)).toThrow(/setMotion: view must be a FlowView/);
    expect(() => loadMotion({ chord: true } as never)).toThrow(/unknown option "chord"/);
    expect(() => loadMotion({ easedJoins: 1 as never })).toThrow(/easedJoins must be true or false/);
    expect(() => loadMotion({ easeDistance: 0 })).toThrow(/easeDistance must be a number of metres > 0/);
  });
});
