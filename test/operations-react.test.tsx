// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type Inspected, doorStates, operationsTimeline, truckStates } from '../src/operations/index.js';
import { DoorBoard, Inspector, type Site, TruckLists, hourMinute } from '../src/operations/react/index.js';
import { doorMarkers } from '../src/operations/three.js';
import type { ViewLike } from '../src/react/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const dock = (id: string, z: number, mode: string, output?: string) => ({ type: 'dock', id, position: [0, 0, z], mode, interval: 3600, capacity: 20, handlingTime: 60, ...(output && { output }) });
const timeline = () =>
  operationsTimeline(
    {
      version: 1,
      duration: 14_400,
      nodes: [
        dock('in-1', 0, 'inbound', 'check'),
        dock('in-2', 5, 'inbound', 'sink'),
        dock('turn', 10, 'inbound', 'sink'),
        dock('out', 15, 'outbound'),
        { type: 'station', id: 'check', position: [4, 0, 0], processTime: 150, output: 'sink' },
        { type: 'sink', id: 'sink' },
        { type: 'source', id: 's1', interval: 70, output: 'out' },
        { type: 'source', id: 's2', interval: 60, output: 'turn' },
      ],
      failures: [{ target: 'out', at: 5000, duration: 600 }],
    },
    {
      operations: 1,
      docks: {
        'in-1': { appointments: [{ id: 'A1', at: 600, loads: 20, leaveBy: 2700 }, { id: 'A2', at: 1500, loads: 12, leaveBy: 9000 }] },
        'in-2': { appointments: [{ id: 'B1', at: 0, loads: 8, leaveBy: 1200 }, { id: 'B2', at: 9000, loads: 8 }, { id: 'B3', at: 9100, noShow: 1 }], closures: [{ from: 1500, to: 5000, reason: 'leveler repair' }] },
        turn: { mode: 'both', appointments: [{ id: 'C1', at: 300, loads: 10, takes: 12, leaveBy: 1500 }] },
        out: { appointments: [{ id: 'D1', at: 1200, loads: 15, leaveBy: 3600 }] },
      },
    },
    { seed: 1 },
  );

/** A view over the timeline whose time is set by hand. */
function viewOf(tl: ReturnType<typeof timeline>) {
  const frames = new Set<() => void>();
  return {
    get sim() {
      return tl.sim;
    },
    get time() {
      return tl.sim.time;
    },
    on: (e: string, f: () => void) => {
      if (e === 'frame') frames.add(f);
      return () => frames.delete(f);
    },
    async go(t: number) {
      tl.seek(t);
      await act(async () => {
        frames.forEach((f) => f());
        await new Promise((r) => setTimeout(r, 300));
      });
    },
  };
}

afterEach(cleanup);

describe('doorStates', () => {
  it('follows each door through the day', () => {
    const tl = timeline();
    const at = (t: number) => {
      tl.seek(t);
      return Object.fromEntries(doorStates(tl.context).map((d) => [d.id, d]));
    };
    expect(Object.values(at(100)).map((d) => d.status)).toEqual(['booked', 'unloading', 'booked', 'booked']);
    expect(at(30)['in-2']).toMatchObject({ status: 'arriving', truck: 'B1' });
    expect(at(400)['in-2']).toMatchObject({ status: 'unloading', done: 5, total: 8, late: false });
    const d = at(2000);
    expect(d['in-1']).toMatchObject({ status: 'blocked', truck: 'A1', total: 20, next: { truck: 'A2', waiting: true } });
    expect(d['in-2']).toMatchObject({ status: 'closed', reason: 'leveler repair', next: { truck: 'B2', at: 9000, waiting: false } });
    expect(d.turn).toEqual({ id: 'turn', kind: 'both', status: 'free', late: false });
    expect(d.out).toMatchObject({ status: 'loading', truck: 'D1', total: 15 });
    expect(d.out!.ready).toBeUndefined();
    // 20 pallets at 150 s each: past 2700 for sure before it is past it.
    expect(at(2600)['in-1']!.late).toBe(true);
    expect(at(5100).out!.status).toBe('down');
    expect(doorStates(tl.context, { ahead: 10_000 })[1]!.status).toBe('booked');
    expect(() => doorStates(tl.context, { ahead: -1 })).toThrow(/ahead/);
  });
});

describe('truckStates', () => {
  it('says where every truck is, and which way its loads go', () => {
    const tl = timeline();
    tl.seek(2000);
    const at2000 = Object.fromEntries(truckStates(tl.context).map((t) => [t.id, t]));
    expect(Object.keys(at2000)).toEqual(['B1', 'C1', 'A1', 'D1', 'A2', 'B2', 'B3']);
    expect(at2000.B1).toMatchObject({ status: 'left', direction: 'inbound', unloaded: 8, late: false });
    expect(at2000.C1).toMatchObject({ status: 'left', direction: 'both', unloaded: 10, loaded: 12, late: true });
    expect(at2000.A2).toMatchObject({ status: 'waiting', door: 'in-1' });
    expect(at2000.D1).toMatchObject({ status: 'at the door', direction: 'outbound' });
    expect(at2000.B2).toMatchObject({ status: 'due', late: false });
    tl.seek(9200);
    expect(truckStates(tl.context).at(-1)).toMatchObject({ id: 'B3', status: 'missing', late: false });
  });
});

describe('the screens', () => {
  it('keep up with the view, also back in time', async () => {
    const tl = timeline();
    const view = viewOf(tl);
    const pick = vi.fn();
    render(
      <>
        <DoorBoard site={() => tl.context} view={view as Loose as ViewLike} onSelect={pick} />
        <TruckLists site={() => tl.context} view={view as Loose as ViewLike} forecast={[{ id: 'B2', at: 'in-2', late: { share: 0.3, low: 0.1, high: 0.5 } }]} />
      </>,
    );
    await view.go(2000);
    const board = screen.getByRole('region', { name: 'Doors' });
    expect(within(board).getByText(/leveler repair/).textContent).toContain('Closed');
    expect(within(board).getByText(/A2 waits since 0:25/)).toBeTruthy();
    fireEvent.click(within(board).getAllByRole('button')[0]!);
    expect(pick).toHaveBeenCalledWith(expect.objectContaining({ id: 'in-1', status: 'blocked' }));
    const lists = screen.getByRole('region', { name: 'Trucks' });
    expect(within(lists).getAllByText('C1')).toHaveLength(2);
    expect(within(lists).getByRole('img', { name: 'Same truck, Late' })).toBeTruthy();
    expect(within(lists).getAllByText('A1')).toHaveLength(1);
    expect(within(lists).getByText('30% chance of leaving late')).toBeTruthy();
    await view.go(100);
    expect(within(board).getAllByText(/Booked/)).toHaveLength(3);
    expect(within(lists).queryByRole('img', { name: 'Same truck, Late' })).toBeNull();
  });

  it('DoorBoard marks a late door, and only that one, with the Late chip in its own words', async () => {
    const tl = timeline();
    const view = viewOf(tl);
    const { container } = render(<DoorBoard site={() => tl.context} view={view as Loose as ViewLike} strings={{ late: 'Spät' }} />);
    await view.go(2600);
    const late = doorStates(tl.context).filter((d) => d.late).map((d) => d.id);
    expect(late).toEqual(['in-1']);
    const chips = Object.fromEntries([...container.querySelectorAll('[data-status]')].map((li) => [li.querySelector('b')!.textContent, li.textContent!.includes('⚠ Spät')]));
    expect(chips).toEqual({ 'in-1': true, 'in-2': false, turn: false, out: false });
    await view.go(100);
    expect(container.textContent).not.toContain('Spät');
  });

  it('show a changed prop at once while the view is paused, for another site too', () => {
    const tl = timeline();
    tl.seek(1000);
    // Paused: no frame comes by itself.
    const view = viewOf(tl);
    const ui = (p: { ahead?: number; keep?: number; what: Inspected | null; site?: Site }) => (
      <>
        <DoorBoard site={p.site ?? (() => tl.context)} view={view as Loose as ViewLike} ahead={p.ahead} />
        <TruckLists site={p.site ?? (() => tl.context)} view={view as Loose as ViewLike} keep={p.keep} />
        <Inspector site={p.site ?? (() => tl.context)} view={view as Loose as ViewLike} what={p.what} />
      </>
    );
    const { container, rerender } = render(ui({ ahead: 0, what: null }));
    const doors = () => [...container.querySelectorAll('[data-status]')].map((e) => e.getAttribute('data-status'));
    const trucks = () => [...container.querySelectorAll('[data-truck]')].map((e) => e.getAttribute('data-truck'));
    const states = (ahead: number) => doorStates(tl.context, { ahead }).map((d) => d.status);
    expect(doors()).toEqual(states(0));
    expect(trucks()).toContain('B1');
    rerender(ui({ ahead: 10_000, keep: 0, what: { truck: 'A1' } }));
    expect(states(10_000)).not.toEqual(states(0));
    expect(doors()).toEqual(states(10_000));
    expect(trucks()).not.toContain('B1');
    expect(screen.getByRole('region', { name: 'Truck A1' })).toBeTruthy();
    rerender(ui({ what: { truck: 'D1' } }));
    expect(screen.getByRole('region', { name: 'Truck D1' }).textContent).toContain('Due');
    // Another site: the same one, earlier.
    const early = timeline();
    early.seek(100);
    rerender(ui({ what: { truck: 'D1' }, site: early.context }));
    expect(doors()).toEqual(doorStates(early.context).map((d) => d.status));
  });

  it('notice that what was chosen while paused is gone after a seek', async () => {
    const tl = operationsTimeline(
      { version: 1, duration: 600, dt: 0.5, nodes: [{ type: 'crew', id: 'people', home: [-3, 0, 0], size: 1 }] },
      { operations: 1, pickAreas: [{ id: 'racks', position: [0, 0, 0], aisles: 1, bays: 4, crew: 'people' }], orders: [{ area: 'racks', list: [{ at: 20, skus: ['A-1'] }] }] },
      { seed: 1, activities: true },
    );
    tl.seek(60);
    const view = viewOf(tl);
    const ui = (what: Inspected | null) => <Inspector site={() => tl.context} view={view as Loose as ViewLike} what={what} />;
    // Nothing at first, which is also what there is to tell of an order that isn't there yet.
    const { container, rerender } = render(ui(null));
    rerender(ui({ order: 'orders/1' }));
    expect(container.textContent).not.toContain('There is no');
    await view.go(5);
    expect(container.textContent).toContain('There is no orders/1 at this time.');
  });

  it('say by when a truck leaves, apart from when it can be ready', () => {
    const tl = timeline();
    tl.seek(400);
    const { container } = render(<DoorBoard site={tl.context} />);
    const card = [...container.querySelectorAll('li')][1]!;
    const d = doorStates(tl.context)[1]!;
    expect(hourMinute(d.ready!)).not.toBe('0:20');
    expect(card.textContent).toContain('Leaves by 0:20');
    expect(card.textContent).toContain(`Ready ${hourMinute(d.ready!)} at the soonest`);
  });

  it('leave out trucks gone for longer than asked, and no others', () => {
    const tl = timeline();
    tl.seek(4000);
    const gone = 4000 - truckStates(tl.context).find((t) => t.id === 'B1')!.left!;
    const shown = (keep: number) => {
      const { container } = render(<TruckLists site={tl.context} keep={keep} />);
      const ids = [...container.querySelectorAll('[data-truck]')].map((r) => r.getAttribute('data-truck'));
      cleanup();
      return ids;
    };
    expect(shown(gone + 1)).toContain('B1');
    expect(shown(gone - 1)).not.toContain('B1');
  });

  it('can be translated, kept short, and refuse a wrong site', () => {
    const tl = timeline();
    tl.seek(9200);
    const { container } = render(<TruckLists site={tl.context} keep={600} strings={{ inbound: 'Eingang', status: { missing: 'Kommt nicht' } as Loose }} />);
    expect(screen.getByRole('columnheader', { name: 'Eingang' })).toBeTruthy();
    expect(screen.getByText(/Kommt nicht/)).toBeTruthy();
    expect([...container.querySelectorAll('[data-truck]')].map((r) => r.getAttribute('data-truck'))).not.toContain('B1');
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<DoorBoard site={undefined as Loose} />)).toThrow(/<DoorBoard>: site must be/);
    expect(() => render(<TruckLists site={tl.context} strings={{ title: 5 } as Loose} />)).toThrow(/strings.title must be text/);
    expect(() => render(<TruckLists site={tl.context} keep={-1} />)).toThrow(/keep/);
    quiet.mockRestore();
  });

  it('show the same states over the doors in 3D', () => {
    const tl = timeline();
    tl.seek(2000);
    const m = doorMarkers(() => tl.context, { status: { closed: 'Geschlossen' } })();
    expect(m.map((x) => x.text)).toEqual([expect.stringMatching(/^in-1: Blocked A1 \d+\/20/), 'in-2: Geschlossen', 'turn: Free', expect.stringMatching(/^out: Loading D1 \d+\/15$/)]);
    expect(m[1]!.at).toMatchObject({ x: 0, z: 5 });
  });
});
