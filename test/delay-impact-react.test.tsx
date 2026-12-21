// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { delayImpact, delayTimelines } from '../src/operations/index.js';
import { DelayImpact } from '../src/operations/react/index.js';
import { linkViews } from '../src/operations/three.js';
import type { FlowView } from '../src/three/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
afterEach(cleanup);

/** As in delay-impact.test.ts: A 15 min late at the only door makes B wait and leave late. */
const dock = (): [Loose, Loose] => [
  { version: 1, duration: 7200, nodes: [{ type: 'dock', id: 'd', position: [0, 0, 0], mode: 'inbound', interval: 3600, capacity: 24, handlingTime: 60, output: 'out' }, { type: 'sink', id: 'out' }] },
  { operations: 1, docks: { d: { appointments: [{ id: 'A', at: 600, loads: 10, leaveBy: 2400 }, { id: 'B', at: 1800, loads: 10, leaveBy: 2700 }] } } },
];
const impact = delayImpact(...dock(), { truck: 'A', delay: 900, seeds: [1, 2] });
const rowsOf = (label: string) => within(screen.getByRole('table', { name: label })).getAllByRole('row').slice(1);
const text = (row: HTMLElement) => [...row.querySelectorAll('th, td')].map((c) => c.textContent);

describe('<DelayImpact>', () => {
  it('shows the summary, the doors, the waits, the schedule with what moved, and the fix', () => {
    render(<DelayImpact impact={impact} />);
    expect(screen.getByRole('heading', { name: 'If A is late' })).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'summary' })).getAllByRole('listitem').map((l) => l.textContent)).toEqual(impact.summary);
    expect(rowsOf('Doors').map(text)).toEqual([['d', '24', '24', '+0 min', '2 → 2 / 2']]);
    expect(rowsOf('Waited for a door').map(text)).toEqual([['B', 'd', '0 → 2', '0 → 7', 'only with the delay in 2']]);
    const schedule = rowsOf('Next loading schedule').map(text);
    expect(schedule).toEqual([
      ['A (late)', '0:40', '0:21', '0:36', '+15 min', '0% → 0%'],
      ['B⚠ Made late', '0:45', '0:41', '0:48', '+7 min', '0% → 100%'],
    ]);
    expect(screen.getByRole('region', { name: 'Smallest fix tried' }).textContent).toMatch(/Smallest fix triedbook B for 0:15: other trucks late a run 0 as it is, 1 with the delay, 0 with this/);
    // No orders without a shipping plan, and no crews or fleets here.
    expect(screen.queryByRole('region', { name: 'Orders that slip' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Work waits' })).toBeNull();
  });

  it('makes names buttons, takes other words and times, and cuts long lists', () => {
    const onSelect = vi.fn();
    render(<DelayImpact impact={impact} onSelect={onSelect} top={0} formatTime={(t) => `${Math.round(t)} s`} strings={{ title: (t) => `${t} en retard`, more: (n) => `+${n}` }} />);
    expect(screen.getByRole('heading', { name: 'A en retard' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'A' }));
    expect(onSelect).toHaveBeenCalledWith('A');
    expect(text(rowsOf('Next loading schedule')[0]!)[1]).toBe('2400 s');
    expect(rowsOf('Next loading schedule')).toHaveLength(1);
    expect(screen.getAllByText('+1')).toHaveLength(2);
  });

  it('says when nothing fixes it', () => {
    render(<DelayImpact impact={{ ...impact, fix: undefined, fixes: [], tried: [{ truck: 'B', at: 900 }] }} />);
    expect(screen.getByText('None of the 1 changes tried brings the rest of the schedule back.')).toBeTruthy();
  });

  it('shows both door boards live, each with its own site', () => {
    const { before, after } = delayTimelines(...dock(), { truck: 'A', delay: 900, seed: 1 });
    before.seek(1900);
    after.seek(1900);
    render(<DelayImpact impact={impact} before={{ site: () => before.context }} after={{ site: () => after.context }} />);
    const boards = [screen.getByRole('region', { name: 'As it is' }), screen.getByRole('region', { name: 'With A late' })];
    // At 0:31 A is long gone as it is; with the delay it is still being unloaded and B waits.
    expect(within(boards[0]!).getByRole('listitem').textContent).toMatch(/Unloading · B/);
    expect(within(boards[1]!).getByRole('listitem').textContent).toMatch(/Unloading · A/);
    expect(within(boards[1]!).getByRole('listitem').textContent).toMatch(/B waits since 0:30/);
  });

  it('says what is wrong', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<DelayImpact impact={{} as Loose} />)).toThrow(/<DelayImpact>: impact must be what delayImpact gives/);
    const { before } = delayTimelines(...dock(), { truck: 'A', delay: 900 });
    expect(() => render(<DelayImpact impact={impact} before={{ site: () => before.context }} />)).toThrow(/give before and after together/);
    spy.mockRestore();
  });
});

/** Enough of a FlowView for linkViews. */
function fakeView(): Loose {
  const frames = new Set<() => void>();
  const v: Loose = {
    time: 0,
    playing: false,
    speed: 1,
    camera: { isPerspectiveCamera: true, position: vec(0, 10, 10) },
    controls: { target: vec(0, 0, 0) },
    seek: vi.fn((t: number) => void (v.time = t)),
    play: vi.fn(() => void (v.playing = true)),
    pause: vi.fn(() => void (v.playing = false)),
    setCamera: vi.fn((p: Loose, t: Loose) => {
      v.camera.position = vec(p.x, p.y, p.z);
      v.controls.target = vec(t.x, t.y, t.z);
    }),
    on: (e: string, f: () => void) => {
      if (e === 'frame') frames.add(f);
      return () => frames.delete(f);
    },
    frame: () => frames.forEach((f) => f()),
  };
  return v;
}
function vec(x: number, y: number, z: number): Loose {
  return { x, y, z, distanceToSquared: (o: Loose) => (x - o.x) ** 2 + (y - o.y) ** 2 + (z - o.z) ** 2 };
}

describe('linkViews', () => {
  it('keeps the second view at the time, speed, play and camera of the first', () => {
    const a = fakeView();
    const b = fakeView();
    const stop = linkViews(a as FlowView, b as FlowView);
    a.time = 600;
    a.speed = 8;
    a.camera.position = vec(5, 5, 5);
    a.frame();
    expect([b.time, b.speed]).toEqual([600, 8]);
    expect(b.setCamera).toHaveBeenLastCalledWith({ x: 5, y: 5, z: 5 }, { x: 0, y: 0, z: 0 });
    a.playing = true;
    a.time = 600.5;
    a.frame();
    expect(b.play).toHaveBeenCalledTimes(1);
    // A little drift while both play is left alone; more is not.
    expect(b.time).toBe(600);
    a.time = 610;
    a.frame();
    expect(b.time).toBe(610);
    a.playing = false;
    a.frame();
    expect(b.pause).toHaveBeenCalledTimes(1);
    stop();
    a.time = 900;
    a.frame();
    expect(b.time).toBe(610);
  });

  it('can leave the camera alone, and checks what it is given', () => {
    const a = fakeView();
    const b = fakeView();
    linkViews(a as FlowView, b as FlowView, { camera: false });
    a.camera.position = vec(1, 2, 3);
    a.frame();
    expect(b.setCamera).not.toHaveBeenCalled();
    expect(() => linkViews(a as FlowView, a as FlowView)).toThrow(/two different views/);
    expect(() => linkViews(a as FlowView, {} as FlowView)).toThrow(/give two FlowViews/);
    expect(() => linkViews(a as FlowView, b as FlowView, { drift: -1 })).toThrow(/drift must be/);
  });
});
