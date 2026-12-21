// @vitest-environment jsdom
// FlowView drawing a WorkerTimeline: the same loads in the same places as a view of the
// main-thread timeline, exactly, once the worker has reached the time asked for.
import { afterEach, describe, expect, it } from 'vitest';
import { InstancedMesh, Matrix4, Mesh, type Object3D, Vector3 } from 'three';
import { scenarioTimeline } from '../src/scenario/build.js';
import { FlowView, defaultDescribeNode } from '../src/three/index.js';
import { WorkerTimeline, type WorkerEventLike, type WorkerLike } from '../src/worker/index.js';
import { LiveRunner } from '../src/worker/live-serve.js';
import type { LiveCommand } from '../src/worker/live-protocol.js';
import { goodsToPersonSpec } from '../examples/scenarios/goods-to-person.js';
import { crewSpec, fulfilmentSpec } from './fixtures/moving-equipment.js';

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

/** The worker side in this thread, answering asynchronously. */
function inProcess(): WorkerLike {
  const fns: ((e: WorkerEventLike) => void)[] = [];
  let stopped = false;
  const runner = new LiveRunner((m) => setTimeout(() => !stopped && fns.forEach((fn) => fn({ data: m })), 0));
  return {
    postMessage: (m) => void setTimeout(() => !stopped && runner.handle(m as LiveCommand), 0),
    addEventListener: (type, fn) => void (type === 'message' && fns.push(fn)),
    terminate: () => {
      stopped = true;
      runner.close();
    },
  };
}

const views: FlowView[] = [];
const timelines: WorkerTimeline[] = [];
function view(source: unknown) {
  const container = document.createElement('div');
  document.body.append(container);
  const v = new FlowView({ container, source: source as never, renderer: stubRenderer(), autoplay: false, heat: 'utilisation' });
  views.push(v);
  return v;
}
afterEach(() => {
  for (const v of views.splice(0)) v.dispose();
  for (const t of timelines.splice(0)) t.dispose();
  document.body.innerHTML = '';
});

/** Each drawn load's position (from its instance matrix), rounded, sorted: the picture's loads. */
function drawn(v: FlowView): string[] {
  const out: string[] = [];
  const m = new Matrix4();
  const p = new Vector3();
  v.loads.object.traverse((o) => {
    if (!(o instanceof InstancedMesh)) return;
    for (let i = 0; i < o.count; i++) {
      o.getMatrixAt(i, m);
      p.setFromMatrixPosition(m);
      out.push(`${v.loads.idOf(o, i)}:${p.x.toFixed(4)},${p.y.toFixed(4)},${p.z.toFixed(4)}`);
    }
  });
  return out.sort();
}

/**
 * The equipment as drawn: every object under the view's equipment group (vehicles, people,
 * shuttles, lift carriages, sorter trays, trucks, robot arms...), its place in the scene, whether
 * it shows, each instance of an instanced mesh, and each mesh's colour (the heat map tints them).
 */
function picture(v: FlowView): Map<string, string> {
  const out = new Map<string, string>();
  const m = new Matrix4();
  v.equipment.updateMatrixWorld(true);
  const walk = (o: Object3D, path: string) => {
    o.children.forEach((c, i) => {
      const p = `${path}/${c.name || c.type}#${i}`;
      let s = `${c.visible}|${c.matrixWorld.elements.join(',')}`;
      if (c instanceof InstancedMesh) {
        s += `|n=${c.count}`;
        for (let k = 0; k < c.count; k++) s += `|${(c.getMatrixAt(k, m), m.elements.join(','))}`;
      }
      if (c instanceof Mesh && !Array.isArray(c.material)) s += `|c=${(c.material as { color?: { getHexString(): string } }).color?.getHexString() ?? ''}`;
      out.set(p, s);
      walk(c, p);
    });
  };
  walk(v.equipment, '');
  return out;
}

/** Where every rider (person, vehicle, shuttle, lift) would look from. */
function eyes(v: FlowView): Record<string, unknown> {
  const index = (v as unknown as { riderIndex: Map<string, { rider: { eye(n: unknown, out: object): unknown }; node: string }> }).riderIndex;
  const out: Record<string, unknown> = {};
  for (const [id, { rider, node }] of index) out[id] = rider.eye(v.sim.node(node), { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });
  return out;
}

describe('FlowView with a WorkerTimeline source', () => {
  it('draws what a main-thread view draws at the same time, after seek + ready(), and after a seek back', async () => {
    const spec = goodsToPersonSpec();
    const wt = new WorkerTimeline(spec, { worker: inProcess() });
    timelines.push(wt);
    const live = view(wt);
    const main = view(scenarioTimeline(spec));
    for (const t of [120, 600, 240]) {
      live.seek(t);
      await wt.ready();
      live.renderAt(t);
      main.renderAt(t);
      expect(live.time).toBe(main.time);
      expect(live.loads.count).toBe(main.loads.count);
      expect(live.loads.count).toBeGreaterThan(10);
      expect(drawn(live)).toEqual(drawn(main));
      // Labels and the summary read the shown loads and the info channel.
      const id = live.sim.loads.next().value!.id;
      live.select(id);
      main.select(id);
      expect(live.selected?.holder?.id).toBe(main.selected?.holder?.id);
      expect(live.summary()).toBe(main.summary());
    }
  }, 60_000);

  for (const [name, spec, times] of [
    ['a fulfilment centre: forklifts, aisle shuttles and lifts, a tilt-tray sorter, trucks, palletizers', fulfilmentSpec(), [200, 600, 350]],
    // Times when the robot arm is picking: at rest it eases back frame by frame, so its angle then
    // depends on how many frames a view has drawn (in any view), not only on the time.
    ['walking crew and a robot workstation', crewSpec(), [400, 1300, 640]],
  ] as const) {
    it(`draws the moving equipment as a main-thread view does, at several times and after a seek back: ${name}`, async () => {
      const wt = new WorkerTimeline(spec, { worker: inProcess() });
      timelines.push(wt);
      const live = view(wt);
      const main = view(scenarioTimeline(spec));
      const pictures: Map<string, string>[] = [];
      for (const t of times) {
        live.seek(t);
        await wt.ready();
        live.renderAt(t);
        main.renderAt(t);
        expect(live.time).toBe(main.time);
        expect(drawn(live)).toEqual(drawn(main));
        const got = picture(live);
        const want = picture(main);
        expect(got.size).toBe(want.size);
        for (const [k, s] of want) expect(got.get(k), `${k} at ${t}`).toBe(s);
        expect(eyes(live)).toEqual(eyes(main));
        // Hover text reads counts, states and utilisation off the nodes.
        for (const node of main.sim.nodes) expect(defaultDescribeNode(live.sim.node(node.id), live.sim)).toBe(defaultDescribeNode(node, main.sim));
        expect(live.summary()).toBe(main.summary());
        pictures.push(want);
      }
      // The equipment moved between those times, so the comparison above covered moving parts.
      const moved = [...pictures[0]!.keys()].filter((k) => pictures.some((p) => p.get(k) !== pictures[0]!.get(k))).map((k) => k.split('/')[1]!.split(':')[0]!);
      const kinds = name.startsWith('walking') ? ['crew', 'workstation'] : ['aisle', 'dock', 'fleet', 'palletizer', 'sorter'];
      for (const kind of kinds) expect(moved, kind).toContain(kind);
    }, 120_000);
  }

  it('keeps showing what it had until the worker answers a seek, then the new time', async () => {
    const wt = new WorkerTimeline(goodsToPersonSpec(), { worker: inProcess() });
    timelines.push(wt);
    const v = view(wt);
    v.seek(300);
    await wt.ready();
    v.renderAt(300);
    const before = drawn(v);
    v.seek(900);
    // Asked, not answered yet: the clock says 900, the loads are still those of 300.
    expect(v.time).toBe(900);
    expect(drawn(v)).toEqual(before);
    await wt.ready();
    v.renderAt(900);
    expect(drawn(v)).not.toEqual(before);
  }, 60_000);
});
