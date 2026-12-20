// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Color, type InstancedMesh } from 'three';
import { afterEach, describe, expect, it } from 'vitest';
import { Simulation } from '../src/core/index.js';
import { operationsTimeline, recordFloor, runOperations } from '../src/operations/index.js';
import { FloorHeatBar } from '../src/operations/react/index.js';
import { floorHeat } from '../src/operations/three.js';
import { heatColor } from '../src/three/heat.js';
import { FlowView } from '../src/three/index.js';
import { breathe } from './helpers/yielding.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const views: FlowView[] = [];
afterEach(async () => {
  cleanup();
  for (const v of views.splice(0)) v.dispose();
  await breathe();
});

/** Two vehicles on one lane from x 0 to x 20, with a load to carry every 20 s. */
const site: Loose = {
  version: 1,
  duration: 1200,
  dt: 0.25,
  nodes: [
    { type: 'fleet', id: 'cars', vehicles: 2, waypoints: { a: [0, 0, 0.5], m: [10, 0, 0.5], b: [20, 0, 0.5], h: [0, 0, 8] }, lanes: [['a', 'm'], ['m', 'b'], ['h', 'a']], homes: ['h'], pickups: [{ id: 'p', at: 'a' }], dropoffs: [{ id: 'd', at: 'b', output: 'out' }] },
    { type: 'source', id: 'in', interval: 20, output: 'p' },
    { type: 'sink', id: 'out' },
  ],
};
const picks: Loose = { version: 1, duration: 1800, dt: 0.25, nodes: [{ type: 'crew', id: 'people', home: [-3, 0, 0], size: 2 }] };
const picksOps: Loose = {
  operations: 1,
  pickAreas: [{ id: 'racks', position: [0, 0, 0], aisles: 2, bays: 6, crew: 'people' }],
  orders: [{ area: 'racks', list: [{ at: 0, skus: ['A-1', 'A-1', 'A-2'] }, { at: 10, skus: ['A-1'] }] }],
};
const view = (source: Loose) => {
  const renderer = { domElement: document.createElement('canvas'), setPixelRatio() {}, setSize() {}, render() {}, dispose() {}, shadowMap: {}, info: { render: { calls: 0, triangles: 0 } } };
  const v = new FlowView({ container: document.createElement('div'), source, renderer: renderer as never, autoplay: false });
  views.push(v);
  return v;
};
const tiles = (v: FlowView) => v.scene.getObjectByName('floor-heat') as InstancedMesh | undefined;

describe('recordFloor', () => {
  it('counts who comes into each square, and changes nothing in the run', () => {
    const none = { operations: 1 };
    const a = runOperations(site, none, {});
    const b = runOperations(site, none, { floor: true });
    expect(b.sim.metrics.count('out.consumed')).toBe(a.sim.metrics.count('out.consumed'));
    expect(a.built.floor).toBeUndefined();
    const on = b.built.floor!.values('traffic').filter((c) => c.z === 0.5 && c.x > 1 && c.x < 19);
    // Every metre of the lane, each passed at least twice (there and back) for each load.
    expect(on.map((c) => c.x).sort((x, y) => x - y)).toEqual(Array.from({ length: 18 }, (_, i) => i + 1.5));
    const moved = b.sim.metrics.count('out.consumed');
    for (const c of on) expect(c.value).toBeGreaterThanOrEqual(moved);
  });

  it('counts the same with longer steps, and checks its options', () => {
    const sum = (dt: number) => runOperations({ ...site, dt, nodes: [{ ...site.nodes[0], vehicles: 1 }, ...site.nodes.slice(1)] }, { operations: 1 }, { floor: { cell: 2 } }).built.floor!.values('traffic').reduce((n, c) => n + c.value, 0);
    expect(Math.abs(sum(1) / sum(0.1) - 1)).toBeLessThan(0.08);
    expect(() => recordFloor(new Simulation(), {}, { cell: 0 })).toThrow(/cell must be from 0.25/);
  });

  it('two vehicles that meet on one lane wait for each other', () => {
    const f = runOperations(site, { operations: 1 }, { floor: true }).built.floor!;
    expect(f.vehicles).toBe(2);
    expect(f.values('waiting').reduce((n, c) => n + c.value, 0)).toBeGreaterThan(10);
  });
});

describe('floorHeat', () => {
  it('shows picks by bay without a record of the floor', () => {
    const { built, sim } = runOperations(picks, picksOps, {});
    expect(built.pickAreas[0]!.picksByBay().reduce((n, b) => n + b.picks, 0)).toBe(4);
    const v = view(sim);
    const h = floorHeat(v, built, 'picks');
    expect(tiles(v)!.count).toBe(2);
    expect(h.top).toBe(3);
    // Three lines picked from one bay, one from the other: the dark end of the colours, and a third of the way to it.
    const color = new Color();
    const shades = [0, 1].map((i) => (tiles(v)!.getColorAt(i, color), color.getHexString()));
    expect(shades.sort()).toEqual([3, 1].map((n) => heatColor(n / 3, color).getHexString()).sort());
    expect(() => h.show('traffic')).toThrow(/build the site with \{ floor: true \}/);
    expect(h.kind).toBe('picks');
    expect(() => h.show('heat' as Loose)).toThrow(/kind must be one of/);
    h.show(null);
    expect(tiles(v)).toBeUndefined();
    h.dispose();
  });

  it('follows the time shown, back too', () => {
    const t = operationsTimeline(site, { operations: 1 }, { floor: true });
    const v = view(t);
    v.seek(600);
    const h = floorHeat(v, () => t.context);
    const late = h.top;
    v.seek(100);
    expect(h.top).toBeLessThan(late);
    h.dispose();
    expect(tiles(v)).toBeUndefined();
  });
});

describe('<FloorHeatBar>', () => {
  it('offers what the site can show, with a legend', async () => {
    const { built, sim } = runOperations(picks, picksOps, { floor: true });
    const v = view(sim);
    const { unmount } = render(<FloorHeatBar site={built} view={v} />);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Off', 'Traffic', 'Picks']);
    expect(tiles(v)).toBeUndefined();
    act(() => void fireEvent.click(screen.getByRole('button', { name: 'Picks' })));
    expect(tiles(v)!.count).toBe(2);
    await waitFor(() => expect(screen.getByRole('group').textContent).toContain('3 lines or more'));
    fireEvent.click(screen.getByRole('button', { name: 'Off' }));
    expect(tiles(v)).toBeUndefined();
    fireEvent.click(screen.getByRole('button', { name: 'Traffic' }));
    unmount();
    expect(tiles(v)).toBeUndefined();
  });
});
