// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ORDER_STAGES, orderProgress, planAgainstActual, runOperations } from '../src/operations/index.js';
import { OrderProgressChart, PlanChart } from '../src/operations/react/index.js';
import { breathe } from './helpers/yielding.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
// No @types/node here: the name is a variable so that tsc doesn't look for it.
const mod = (name: string): Promise<Loose> => import(/* @vite-ignore */ name);
const { readFileSync } = await mod('node:fs');
const load = (f: string): Loose => JSON.parse(readFileSync(`examples/operations/${f}`, 'utf8'));

/** A dock where nothing is random: 60 s a pallet. */
const site = (handlingTime = 60): Loose => ({
  version: 1,
  duration: 14_400,
  nodes: [
    { type: 'dock', id: 'in', position: [0, 0, 0], mode: 'inbound', interval: 3600, capacity: 20, handlingTime, output: 'sink' },
    { type: 'sink', id: 'sink' },
  ],
});
const trucks = (list: Loose[]): Loose => ({ operations: 1, docks: { in: { appointments: list } } });
const three = trucks([
  { id: 'A', at: 0, loads: 10, leaveBy: 1200 },
  { id: 'B', at: 1500, loads: 10, leaveBy: 2700 },
  { id: 'C', at: 3000, loads: 10 },
]);

// The runs are seconds of work in one go: lets the test worker answer in between.
afterEach(async () => {
  cleanup();
  await breathe();
});

describe('planAgainstActual', () => {
  it('counts a load as booked when its truck has to have left, and as done when it is moved', () => {
    const p = planAgainstActual(site(), three, { seeds: [1, 2], every: 300 });
    const at = (t: number) => p.points.find((x) => x.t === t)!;
    expect(p.until).toBe(2700 + 3600);
    expect(p.points.map((x) => x.booked).filter((b, i, l) => b !== l[i - 1])).toEqual([0, 10, 20]);
    expect(at(900).booked).toBe(0);
    expect(at(1200)).toMatchObject({ booked: 10, forecast: { low: 10, middle: 10, high: 10 } });
    // C has no leaveBy: it isn't due at any time, so it is in neither.
    expect(p.points.at(-1)).toMatchObject({ booked: 20, forecast: { middle: 20 } });
    expect(p).toMatchObject({ behind: 0, level: { early: 0, middle: 0, latest: 0 }, never: { share: 0 } });
  });

  it('says how far behind it is, when it is level again, and what is still to come', () => {
    const slow = planAgainstActual(site(150), three, { now: 1200, seeds: [1, 2, 3] });
    // 10 pallets at 150 s take 1500 s and the door time.
    expect(slow.behind).toBeGreaterThan(0);
    expect(slow.behind).toBeLessThan(10);
    expect(slow.level.middle).toBeGreaterThan(1500);
    expect(slow.level.middle).toBeLessThanOrEqual(2100);
    expect(slow.points.filter((x) => x.done !== undefined).at(-1)!.t).toBe(1200);
    expect(slow.points.filter((x) => x.forecast)[0]!.t).toBe(1200);
    // Level for now, late later.
    const later = planAgainstActual(site(150), three, { now: 300, seeds: [1, 2] });
    expect(later.behind).toBeLessThanOrEqual(0);
    expect(later.worst.behind).toBeGreaterThan(0);
    expect(later.worst.t).toBeGreaterThanOrEqual(1200);
    const never = planAgainstActual(site(150), three, { now: 2700, until: 2800, seeds: [1, 2] });
    expect(never.level).toEqual({});
    expect(never.never.share).toBe(1);
  });

  it('expects nothing of a truck that never comes', () => {
    const p = planAgainstActual(site(), trucks([{ id: 'A', at: 0, loads: 10, leaveBy: 1200, noShow: 1 }, { id: 'B', at: 1500, loads: 4, leaveBy: 2700 }]), { seeds: [1] });
    expect(p.points.at(-1)).toMatchObject({ booked: 4, forecast: { middle: 4 } });
  });

  it('adds up to the orders planned and loaded, with a shipping plan', () => {
    const s = load('ship-waves.json');
    const o = load('ship-waves-operations.json');
    const p = planAgainstActual(s, o, { now: 16_200, seeds: [1, 2] });
    const { built } = runOperations(s, o, { duration: 16_200 });
    const loaded = built.doors.flatMap((d) => d.visits).reduce((n, v) => n + (v.leaveBy === undefined ? 0 : v.loaded + v.unloaded), 0);
    expect(p.points.find((x) => x.t === 16_200)!.done).toBe(loaded);
    expect(loaded).toBeGreaterThan(50);
    const done = p.points.map((x) => x.done ?? x.forecast!.middle);
    expect(done.every((x, i) => i === 0 || x >= done[i - 1]!)).toBe(true);
  }, 60_000);

  it('refuses what makes no sense', () => {
    expect(() => planAgainstActual(site(), trucks([{ id: 'A', at: 0, loads: 10 }]))).toThrow(/no booked truck has a leaveBy/);
    expect(() => planAgainstActual(site(), three, { now: -1 })).toThrow(/now must be/);
    expect(() => planAgainstActual(site(), three, { every: 1 })).toThrow(/every must be/);
    expect(() => planAgainstActual(site(), three, { now: 100, until: 50 })).toThrow(/until must be/);
    expect(() => planAgainstActual(site(), three, { sedes: [1] } as Loose)).toThrow(/sedes/);
  });
});

describe('orderProgress', () => {
  const { built } = runOperations(load('ship-waves.json'), load('ship-waves-operations.json'), { duration: 16_200 });
  const records = built.shipping[0]!.records;

  it('counts every order once, at the furthest it got', () => {
    for (const by of ['service', 'truck'] as const) {
      const rows = orderProgress(built, by);
      expect(rows.reduce((n, r) => n + r.total, 0)).toBe(records.filter((r) => by === 'service' || r.promised !== undefined).length);
      for (const r of rows) expect(ORDER_STAGES.reduce((n, k) => n + r.now[k], 0)).toBe(r.total);
    }
    const all = orderProgress(built);
    expect(all.reduce((n, r) => n + r.now.shipped, 0)).toBe(records.filter((r) => r.left !== undefined).length);
    expect(all.reduce((n, r) => n + r.late, 0)).toBe(records.filter((r) => (r.left ?? 16_200) > r.shipBy).length);
  });

  it('lists the waves in order, without orders not released yet', () => {
    const waves = orderProgress(built, 'wave');
    const times = waves.map((w) => w.group as number);
    expect(times.length).toBeGreaterThan(3);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(waves.every((w) => w.now.planned === 0)).toBe(true);
    expect(() => orderProgress(built, 'wav' as Loose)).toThrow(/"service", "wave" or "truck"/);
  });

  it('is shown as a table with the numbers', () => {
    render(<OrderProgressChart site={built} strings={{ late: 'Zu spät' }} />);
    const rows = orderProgress(built);
    const row = screen.getByRole('rowheader', { name: String(rows[0]!.group) }).closest('tr')!;
    expect(within(row).getAllByRole('cell').slice(1).map((c) => c.textContent)).toEqual([...ORDER_STAGES.map((k) => String(rows[0]!.now[k])), String(rows[0]!.total), rows[0]!.late ? `⚠ ${rows[0]!.late}` : '0']);
    expect(screen.getByRole('columnheader', { name: 'Zu spät' })).toBeTruthy();
  });
});

describe('<PlanChart>', () => {
  const plan = planAgainstActual(site(150), three, { now: 300, seeds: [1, 2] });

  it('warns of what is still to come, and can be read with the keyboard and as a table', () => {
    render(<PlanChart plan={plan} />);
    expect(screen.getByText(/^1 load ahead of the bookings; up to \d+ behind later, at 0:45$/)).toBeTruthy();
    const chart = screen.getByRole('img', { name: /Plan against actual.*arrow keys/ });
    fireEvent.keyDown(chart, { key: 'End' });
    expect(screen.getByText('Booked: 20')).toBeTruthy();
    expect(screen.getByText(/^Forecast: 20/)).toBeTruthy();
    fireEvent.keyDown(chart, { key: 'Home' });
    expect(screen.getByText('Done: 0')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Table' }));
    expect(screen.getAllByRole('row')).toHaveLength(plan.points.length + 1);
  });

  it('refuses something else', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<PlanChart plan={{} as Loose} />)).toThrow(/<PlanChart>: plan must be what planAgainstActual gives/);
    quiet.mockRestore();
  });
});
