// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Inspected, type OrderDetails, type TruckDetails, type WorkerDetails, inspect, orderKey, operationsTimeline, recordActivities, buildOperations, runOperations, truckStates } from '../src/operations/index.js';
import { Simulation } from '../src/core/index.js';
import { Inspector, TruckLists } from '../src/operations/react/index.js';
import { breathe } from './helpers/yielding.js';

// The runs are seconds of work in one go: lets the test worker answer in between.
afterEach(async () => {
  cleanup();
  await breathe();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const { readFileSync } = await ((m: string) => import(m) as Promise<Loose>)('node:fs');
const read = (f: string): Loose => JSON.parse(readFileSync(`examples/operations/${f}.json`, 'utf8'));
const ship = runOperations(read('ship-waves'), read('ship-waves-operations'), { duration: 13_000, activities: true }).built;
await breathe();
const lift = runOperations(read('forklift-crew'), read('forklift-crew-operations'), { duration: 5000, activities: true }).built;
const records = ship.shipping[0]!.records;
const gone = records.find((r) => r.left !== undefined)!;

describe('inspect', () => {
  it('a truck: what happened to it and the orders on it', () => {
    const d = inspect(ship, { truck: gone.truck! }) as TruckDetails;
    const v = ship.doors.flatMap((x) => x.visits).find((x) => x.id === gone.truck)!;
    expect(d).toMatchObject({ kind: 'truck', id: gone.truck, status: 'left', loaded: v.loaded });
    expect(d.steps).toEqual([{ step: 'arrived', t: v.arrived }, { step: 'called', t: v.called }, { step: 'docked', t: v.docked }, { step: 'left', t: v.left }]);
    expect(d.orders).toHaveLength(v.loaded);
    expect(d.orders).toContain(orderKey(gone.order));
    const due = inspect(ship, { truck: 'south-4', at: 'door-2' }) as TruckDetails;
    expect(due.status).toBe('due');
    expect(due.steps.every((s) => s.t === undefined)).toBe(true);
    expect(inspect(ship, { truck: 'south-4', at: 'door-1' })).toBeUndefined();
  });

  it('an order: its steps, in order of time, and who did what for it', () => {
    const key = orderKey(gone.order);
    const d = inspect(ship, { order: key }) as OrderDetails;
    expect(d).toMatchObject({ id: key, truck: gone.truck, service: gone.service, late: gone.left! > gone.shipBy });
    const times = d.steps.map((s) => s.t!);
    expect(times).toHaveLength(6);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(d.skus).toEqual(gone.order.lines.map((l) => l.sku));
    expect(new Set(d.tasks!.flatMap((t) => t.sku ?? []))).toEqual(new Set(d.skus));
    expect(inspect(ship, { order: 'orders/99999' })).toBeUndefined();
  });

  it('a person and a vehicle: what they do now and how they spent the time', () => {
    const p = inspect(ship, { worker: 'pickers/person/0' }, { tasks: 3 }) as WorkerDetails;
    const all = ship.activities!.rows({ actor: 'pickers/person/0' });
    expect(p.tasks).toEqual(all.slice(-3));
    expect(p.done).toBe(all.filter((r) => r.end !== undefined).length);
    expect(p.share!.travel + p.share!.handling).toBeLessThanOrEqual(1);
    expect(p.walked).toBeGreaterThan(100);
    const v = inspect(lift, { worker: 'forklifts/vehicle/0' }) as WorkerDetails;
    expect(v.worker).toBe('vehicle');
    expect(v.charge).toBeGreaterThan(0);
    expect(v.charge).toBeLessThanOrEqual(1);
    for (const w of ['pickers/person/99', 'pickers/vehicle/0', 'forklifts', 'nobody/person/0', 'pack']) expect(inspect(ship, { worker: w })).toBeUndefined();
  });

  it('a vehicle and its driver name each other\'s work', () => {
    const { activities: _, ...rest } = lift;
    const tl = operationsTimeline(read('forklift-crew'), read('forklift-crew-operations'), { activities: true });
    let d: WorkerDetails | undefined;
    for (let t = 60; t < 3600 && !d?.driver; t += 30) {
      tl.seek(t);
      d = inspect(tl.context, { worker: 'forklifts/vehicle/0' }) as WorkerDetails;
    }
    expect(d!.driver).toMatch(/^floor\/person\/\d+$/);
    expect(inspect(tl.context, { worker: d!.driver! })).toMatchObject({ worker: 'person', status: 'working', task: { actor: d!.driver } });
    // Without a record there is no list, and the rest is the same.
    const bare = inspect(rest, { worker: 'forklifts/vehicle/0' }) as WorkerDetails;
    expect(bare.tasks).toBeUndefined();
    expect(bare.charge).toBe((inspect(lift, { worker: 'forklifts/vehicle/0' }) as WorkerDetails).charge);
  });

  it('refuses what it can\'t read', () => {
    for (const x of [undefined, 'north-1', {}] as Loose[]) expect(() => inspect(ship, x)).toThrow(/say what to look at/);
  });
});

describe('activities: true', () => {
  it('records the same as recordActivities, and changes no result', () => {
    const [s, o] = [read('ship-waves'), read('ship-waves-operations')];
    const sim = new Simulation({ seed: s.seed, dt: s.dt });
    buildOperations(sim, s, o);
    const log = recordActivities(sim);
    sim.run(4000);
    const own = runOperations(s, o, { duration: 4000, activities: true });
    expect(own.built.activities!.rows()).toEqual(log.rows());
    const without = runOperations(s, o, { duration: 4000 });
    expect(without.built.activities).toBeUndefined();
    const times = (b: typeof own.built) => b.shipping[0]!.records.map((r) => [r.placed, r.released, r.picked, r.staged, r.loaded]);
    expect(times(own.built).length).toBeGreaterThan(20);
    expect(times(own.built)).toEqual(times(without.built));
  });
});

describe('<Inspector>', () => {
  it('goes from a truck to an order to who picked it, and closes', () => {
    const on = vi.fn();
    const show = (what: Inspected | null) => <Inspector site={ship} what={what} onWhat={on} />;
    const { rerender, container } = render(show({ truck: gone.truck! }));
    const key = orderKey(gone.order);
    fireEvent.click(screen.getByRole('button', { name: key }));
    expect(on).toHaveBeenLastCalledWith({ order: key });
    rerender(show({ order: key }));
    expect(screen.getByRole('region', { name: `Order ${key}` })).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: /pickers\/person/ })[0]!);
    expect(on.mock.lastCall![0].worker).toMatch(/^pickers\/person\/\d$/);
    // A station is no one to inspect.
    expect(screen.queryByRole('button', { name: 'pack' })).toBeNull();
    rerender(show(on.mock.lastCall![0]));
    expect(screen.getByText(/% on the way, \d+% working/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(on).toHaveBeenLastCalledWith(null);
    rerender(show(null));
    expect(container.innerHTML).toBe('');
  });

  it('says when there is no such thing, and has plain names without onWhat', () => {
    const { rerender } = render(<Inspector site={ship} what={{ order: 'orders/99999' }} />);
    expect(screen.getByText('There is no orders/99999 at this time.')).toBeTruthy();
    rerender(<Inspector site={ship} what={{ truck: gone.truck! }} most={2} />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.getByText(/^and \d+ more$/)).toBeTruthy();
  });

  it('marks a late order and a late truck, and no other', () => {
    // One picker for the work of several.
    const s = read('ship-waves');
    for (const n of s.nodes) if (n.type === 'crew') n.size = 1;
    // And one truck booked only 100 s before it must leave, so it leaves late (the others leave by their time).
    const ops = read('ship-waves-operations');
    Object.assign(ops.docks['door-1'].appointments[1], { at: 14_300, late: { uniform: [0, 1] } });
    const ship = runOperations({ ...s, dt: 0.5 }, ops, { duration: 16_200 }).built;
    for (const pick of [true, false]) {
      const r = ship.shipping[0]!.records.find((x) => (inspect(ship, { order: orderKey(x.order) }) as OrderDetails).late === pick)!;
      render(<Inspector site={ship} what={{ order: orderKey(r.order) }} />);
      expect(screen.queryAllByText(/Late/)).toHaveLength(pick ? 1 : 0);
      cleanup();
    }
    const trucks = truckStates(ship);
    expect(new Set(trucks.map((t) => t.late)).size).toBe(2);
    for (const t of trucks) {
      render(<Inspector site={ship} what={{ truck: t.id, at: t.at }} />);
      expect(screen.queryAllByText(/Late/)).toHaveLength(t.late ? 1 : 0);
      cleanup();
    }
  });

  it('the truck lists tell which truck is clicked', () => {
    const on = vi.fn();
    render(<TruckLists site={ship} onSelect={on} />);
    fireEvent.click(screen.getByRole('button', { name: 'north-1' }));
    expect(on).toHaveBeenCalledWith(expect.objectContaining({ id: 'north-1', at: 'door-1' }));
  });
});
