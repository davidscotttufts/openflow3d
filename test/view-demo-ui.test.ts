// @vitest-environment jsdom
// Bottleneck callouts on equipment close together are moved apart, like markers.
import { afterEach, describe, expect, it } from 'vitest';
import { Simulation, Sink, Source, Station, vec3 } from '../src/core/index.js';
import { FlowView } from '../src/three/index.js';

const stubRenderer = () =>
  ({
    domElement: document.createElement('canvas'),
    setPixelRatio() {},
    setSize() {},
    render() {},
    dispose() {},
    shadowMap: { enabled: false, type: 0 },
    info: { render: { calls: 0, triangles: 0 } },
    outputColorSpace: '',
    toneMapping: 0,
  }) as never;

let v: FlowView | undefined;
afterEach(() => v?.dispose());

/** Busy stations `gap` metres apart, their callouts as boxes in px. */
function callouts(gap: number) {
  const container = document.createElement('div');
  for (const [k, n] of [['clientWidth', 800], ['clientHeight', 600]] as const) Object.defineProperty(container, k, { value: n });
  document.body.append(container);
  const sim = new Simulation({ seed: 1 });
  const sink = new Sink(sim, { id: 'sink' });
  for (let i = 0; i < 4; i++) {
    const st = new Station(sim, { id: `dock-${i}`, position: vec3(i * gap, 0.8, 0), processTime: 50, output: sink });
    new Source(sim, { id: `in-${i}`, output: st, interval: 10 });
  }
  v = new FlowView({ container, source: sim, renderer: stubRenderer(), autoplay: false, bottlenecks: { threshold: 0.5, max: 4 } });
  v.seek(600);
  v.renderAt(600);
  const boxes = ([...container.querySelectorAll('.of3d-bottleneck')] as HTMLElement[])
    .filter((e) => e.style.display !== 'none' && e.style.visibility !== 'hidden')
    .map((e) => {
      const [x, y] = /translate\((-?\d+)px, (-?\d+)px\)/.exec(e.style.transform)!.slice(1).map(Number) as [number, number];
      const w = e.textContent!.length * 6.6 + 21;
      return { l: x - w / 2, r: x + w / 2, t: y - 28.8, b: y };
    });
  return { container, boxes };
}

describe('bottleneck callouts', () => {
  it('do not cover each other when the equipment is close together', () => {
    const { boxes } = callouts(0.3);
    expect(boxes).toHaveLength(4);
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => expect(a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b).toBe(false)));
  });

  it('take their leader lines with them when turned off and on dispose', () => {
    const { container } = callouts(0.05);
    const lines = () => ([...container.children] as HTMLElement[]).filter((e) => e.style.width === '1px' && e.style.zIndex === '1');
    expect(lines().some((e) => e.style.display === 'block')).toBe(true);
    v!.setBottlenecks(false);
    expect(lines().every((e) => e.style.display === 'none')).toBe(true);
    v!.dispose();
    expect(lines()).toHaveLength(0);
  });
});
