// @vitest-environment jsdom
// The robot arm of a workstation is posed by the time, not by the number of frames drawn:
// the same time is the same picture, so a film's frame drawn on its own matches the film.
import { afterEach, describe, expect, it } from 'vitest';
import type { Object3D } from 'three';
import { Timeline, buildScenario } from '../src/core/index.js';
import { FlowView } from '../src/three/index.js';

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

const spec = {
  version: 1,
  nodes: [
    { type: 'source', id: 'orders', output: 'ws1.order', interval: 20, load: { kind: 'order' } },
    { type: 'source', id: 'stock', output: 'ws1.source', interval: 20, load: { kind: 'stock' } },
    { type: 'workstation', id: 'ws1', position: [0, 0.8, 0], pickTime: 4, operator: 'robot', orderOutput: 'out' },
    { type: 'sink', id: 'out' },
  ],
};

const views: FlowView[] = [];
function view(): FlowView {
  const container = document.createElement('div');
  document.body.append(container);
  const v = new FlowView({ container, source: new Timeline((sim) => buildScenario(sim, spec)), renderer: stubRenderer(), autoplay: false } as never);
  views.push(v);
  return v;
}
afterEach(() => {
  for (const v of views.splice(0)) v.dispose();
  document.body.innerHTML = '';
});

/** The arm: the group on the pedestal of the workstation's drawing. */
function arm(v: FlowView): Object3D {
  let g: Object3D | undefined;
  v.scene.traverse((o) => {
    if (o.name === 'workstation:ws1') g = o;
  });
  const a = g?.children.find((c) => c.type === 'Group' && c.children.length === 2);
  if (!a) throw new Error('no robot arm in the scene');
  return a;
}

describe('workstation robot arm', () => {
  it('has one pose for one time, however many frames are drawn', () => {
    const v = view();
    v.renderAt(2); // during the pick, so the arm is swung out
    for (const t of [4, 4.5, 6]) {
      v.renderAt(t);
      const first = arm(v).rotation.y;
      v.renderAt(t);
      v.renderAt(t);
      expect(arm(v).rotation.y).toBe(first);
    }
  });

  it('draws a frame on its own as it is drawn in a sequence of frames', () => {
    const a = view();
    for (let t = 0; t <= 7; t += 1 / 30) a.renderAt(t);
    const b = view();
    b.renderAt(a.time);
    expect(arm(b).rotation.y).toBe(arm(a).rotation.y);
    // Some time after the pick the arm is back at rest.
    b.renderAt(12);
    expect(Math.abs(arm(b).rotation.y)).toBeLessThan(1e-6);
  });

  it('swings while picking and settles from where the pick ended', () => {
    const v = view();
    v.renderAt(2);
    expect(arm(v).rotation.y).toBeCloseTo(Math.sin(2 * 2.4) * 1.3, 9);
    v.renderAt(4.5);
    const settled = arm(v).rotation.y;
    expect(Math.abs(settled)).toBeLessThan(Math.abs(Math.sin(4 * 2.4) * 1.3));
    expect(Math.sign(settled)).toBe(Math.sign(Math.sin(4 * 2.4)));
  });
});
