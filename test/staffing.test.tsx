// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Crew, Simulation, vec3 } from '../src/core/index.js';
import { type StaffingResult, applyChanges, compareStaffing, handleStaffing, runOperations, staffing, staffingInWorker, validateOperations } from '../src/operations/index.js';
import { StaffingChart } from '../src/operations/react/index.js';
import { breathe } from './helpers/yielding.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
/** A crew that serves three desks all day. */
const site = (shifts?: [number, number][]): Loose => ({
  version: 1,
  duration: 14_400,
  dt: 0.5,
  streams: 'separate',
  nodes: [
    { type: 'crew', id: 'team', home: [3, 0, 4], size: 3, ...(shifts && { shifts }) },
    // Three desks with most of a person's work each.
    ...[0, 1, 2].flatMap((i) => [
      { type: 'source', id: `in-${i}`, interval: 60, output: `belt-${i}` },
      { type: 'track', id: `belt-${i}`, path: { start: [-2, 0.8, i * 4], segments: [{ straight: 2 }] }, exits: [`desk-${i}`] },
      { type: 'station', id: `desk-${i}`, position: [0, 0.8, i * 4], processTime: 50, crew: 'team', output: 'out' },
    ]),
    { type: 'sink', id: 'out' },
  ],
  kpis: [{ name: 'Done', count: 'out.consumed' }],
});
const none = { operations: 1 };

// Comparisons are seconds of work in one go: lets the test worker answer in between.
afterEach(async () => {
  vi.restoreAllMocks();
  cleanup();
  await breathe();
});

describe('hours of one person', () => {
  it('replace the crew\'s shifts for them alone', () => {
    const sim = new Simulation();
    const c = new Crew(sim, { id: 'team', home: vec3(0, 0, 0), size: 2, shifts: [[3600, 7200]], hours: [{ person: 1, shifts: [[0, 1800], [5400, 9000]] }], away: [{ person: 1, from: 600, to: 900 }] });
    const there = (t: number) => {
      sim.advanceTo(t);
      return [c.present(0), c.present(1)];
    };
    expect(there(60)).toEqual([false, true]);
    expect(there(700)).toEqual([false, false]);
    expect(there(1000)).toEqual([false, true]);
    expect(there(3700)).toEqual([true, false]);
    expect(there(5500)).toEqual([true, true]);
    expect(there(8000)).toEqual([false, true]);
    expect(there(86_400 + 60)).toEqual([false, true]);
    expect([c.onShift(60), c.personOnShift(0, 60), c.personOnShift(1, 60)]).toEqual([false, false, true]);
  });

  it('the same hours as the crew\'s give the same run', () => {
    const s = site([[1800, 10_800]]);
    const own = { operations: 1, crews: { team: { hours: [0, 1, 2].map((person) => ({ person, shifts: [[1800, 10_800]] })) } } };
    const done = (o: Loose, x = s) => runOperations(x, o).sim.metrics.count('out.consumed');
    expect(done(own)).toBe(done(none));
    expect(done(own, site())).toBe(done(none));
    expect(done(none)).toBeLessThan(done(none, site()));
  });

  it('are checked', () => {
    const says = (hours: Loose) => validateOperations({ operations: 1, crews: { team: { hours } } }, site()).map((i) => `${i.path}: ${i.message}`).join('\n');
    expect(says([{ person: 0, shifts: [[0, 3600]] }])).toBe('');
    expect(says([{ person: 3, shifts: [[0, 3600]] }])).toMatch(/hours\[0\]\.person: must be at most 2/);
    expect(says([{ person: 0, shifts: [] }])).toMatch(/hours\[0\]\.shifts: must be a list/);
    expect(says([{ person: 0, shifts: [[0, 3600], [1800, 7200]] }])).toMatch(/same time of day twice/);
    expect(says([{ person: 0, shifts: [[0, 60]] }, { person: 0, shifts: [[0, 90]] }])).toMatch(/listed twice/);
    expect(() => new Crew(new Simulation(), { id: 'c', home: vec3(0, 0, 0), hours: [{ person: 1, shifts: [[0, 5]] }] })).toThrow(/hours\[0\]\.person/);
    expect(() => new Crew(new Simulation(), { id: 'c', home: vec3(0, 0, 0), hours: [{ person: 0, shifts: [[5, 5]] }] })).toThrow(/hours\[0\]\.shifts/);
  });

  it('are a change; the last one for a person counts', () => {
    const { operations } = applyChanges(site(), none, [{ hours: 'team/person/1', shifts: [[0, 3600]] }, { hours: 'team/person/1', shifts: [[0, 7200]] }]);
    expect(operations.crews).toEqual({ team: { hours: [{ person: 1, shifts: [[0, 7200]] }] } });
    expect(() => applyChanges(site(), none, [{ hours: 'team', shifts: [[0, 1]] }])).toThrow(/hours is for one person of a crew/);
    expect(() => applyChanges(site(), none, [{ hours: 'desk-0/person/0', shifts: [[0, 1]] }])).toThrow(/one person of a crew/);
  });
});

describe('staffing and compareStaffing', () => {
  it('lists everyone\'s hours', () => {
    const [team] = staffing(site([[0, 7200]]), { operations: 1, crews: { team: { away: [{ person: 2, from: 60, reason: 'ill' }] } } }, [{ hours: 'team/person/1', shifts: [[3600, 14_400]] }]);
    expect(team!.people).toEqual([
      { id: 'team/person/0', shifts: [[0, 7200]], own: false, away: [] },
      { id: 'team/person/1', shifts: [[3600, 14_400]], own: true, away: [] },
      { id: 'team/person/2', shifts: [[0, 7200]], own: false, away: [{ from: 60, reason: 'ill' }] },
    ]);
    expect(staffing(site(), none)[0]!.people[0]!.shifts).toEqual([[0, 86_400]]);
  });

  it('two people fewer for half the day: less done, less possible', () => {
    const r = compareStaffing(site(), none, [1, 2].map((i) => ({ hours: `team/person/${i}`, shifts: [[7200, 86_400]] as [number, number][] })), { seeds: [1, 2] });
    const done = r.differences.find((d) => d.kpi === 'Done')!;
    expect(done.diff.mean).toBeLessThan(-10);
    expect(r.before[0]!.hours[0]!.possible).toBeCloseTo(3, 1);
    expect(r.after[0]!.hours[0]!.possible).toBeCloseTo(1, 1);
    expect(r.after[0]!.hours[3]!.possible).toBeCloseTo(3, 1);
  });
});

describe('staffingInWorker', () => {
  /** A worker that answers when told to. */
  const fake = () => {
    const made: { asked: Loose[]; say: (type: string, e: Loose) => void; ended: boolean }[] = [];
    const make = () => {
      const on: Record<string, (e: Loose) => void> = {};
      const w = { asked: [] as Loose[], say: (type: string, e: Loose) => on[type]!(e), ended: false };
      made.push(w);
      return { postMessage: (m: Loose) => void w.asked.push(m), addEventListener: (t: string, f: Loose) => void (on[t] = f), terminate: () => void (w.ended = true) };
    };
    return { made, make };
  };

  it('ends a comparison that a newer one replaces, and reuses an idle worker', async () => {
    const { made, make } = fake();
    const s = staffingInWorker(make as Loose, { seeds: [1, 2] });
    const one = s.compare('a', 'b', []);
    const two = s.compare('a', 'b', [{ shift: 'team', by: 60 }]);
    expect(await one).toBeUndefined();
    expect(made.map((m) => m.ended)).toEqual([true, false]);
    expect(made[1]!.asked).toEqual([{ staffing: 2, scenario: 'a', operations: 'b', changes: [{ shift: 'team', by: 60 }], seeds: [1, 2] }]);
    made[1]!.say('message', { data: { staffing: 1, result: 'old' } });
    made[1]!.say('message', { data: { staffing: 2, result: 'new' } });
    expect(await two).toBe('new');
    const three = s.compare('a', 'b', []);
    expect(made).toHaveLength(2);
    made[1]!.say('message', { data: { staffing: 3, error: 'no such crew' } });
    await expect(three).rejects.toThrow('no such crew');
    const four = s.compare('a', 'b', []);
    made[1]!.say('error', { message: 'script not found' });
    await expect(four).rejects.toThrow(/worker failed: script not found/);
    const five = s.compare('a', 'b', []);
    expect(made).toHaveLength(3);
    s.dispose();
    expect(await five).toBeUndefined();
    expect(made[2]!.ended).toBe(true);
  });

  it('the worker script answers its own messages only', () => {
    expect(handleStaffing({ id: 4 })).toBeUndefined();
    expect(handleStaffing({ staffing: 1, scenario: {}, operations: none, changes: [] })).toEqual({ staffing: 1, error: expect.stringMatching(/Invalid|must/) });
    const r = handleStaffing({ staffing: 2, scenario: site(), operations: none, changes: [], seeds: [1, 2] }) as { result: StaffingResult };
    expect(r.result.differences.every((d) => d.diff.mean === 0)).toBe(true);
  });
});

describe('<StaffingChart>', () => {
  const scenario = site([[3600, 10_800]]);
  const bar = (name: RegExp) => screen.getByRole('button', { name });

  it('moves hours with the keys, tells the changes, and puts them back', async () => {
    const told = vi.fn();
    const result = compareStaffing(scenario, none, [{ hours: 'team/person/1', shifts: [[3600, 12_600]] }], { seeds: [1, 2] });
    const compare = vi.fn((..._: Loose[]) => Promise.resolve(result));
    render(<StaffingChart scenario={scenario} operations={none} compare={compare} onChanges={told} />);
    await waitFor(() => expect(screen.getByText('Work needed')).toBeTruthy());
    expect(told).not.toHaveBeenCalled();
    fireEvent.keyDown(bar(/team\/person\/1, 1:00 to 3:00/), { key: 'ArrowRight' });
    expect(told).toHaveBeenLastCalledWith([{ hours: 'team/person/1', shifts: [[4500, 11_700]] }]);
    fireEvent.keyDown(bar(/team\/person\/1/), { key: 'ArrowRight', shiftKey: true });
    fireEvent.keyDown(bar(/team\/person\/1/), { key: 'ArrowLeft', altKey: true });
    expect(told).toHaveBeenLastCalledWith([{ hours: 'team/person/1', shifts: [[3600, 12_600]] }]);
    await waitFor(() => expect(screen.getByRole('row', { name: /^Done/ })).toBeTruthy());
    expect(compare.mock.lastCall![2]).toEqual([{ hours: 'team/person/1', shifts: [[3600, 12_600]] }]);
    // Back where they were is no change.
    fireEvent.keyDown(bar(/team\/person\/1/), { key: 'ArrowLeft', shiftKey: true });
    fireEvent.keyDown(bar(/team\/person\/1/), { key: 'ArrowLeft', shiftKey: true });
    expect(told).toHaveBeenLastCalledWith([]);
    fireEvent.keyDown(bar(/team\/person\/2/), { key: 'ArrowLeft' });
    fireEvent.click(screen.getByRole('button', { name: 'Put back' }));
    expect(told).toHaveBeenLastCalledWith([]);
    await act(() => breathe());
  });

  it('can be dragged, by the bar or an end, within the day', () => {
    // jsdom (31 on) throws from setPointerCapture for a pointer no real input made active, as
    // fireEvent's are; a browser's pointerdown always has one.
    vi.spyOn(Element.prototype, 'setPointerCapture').mockImplementation(() => {});
    const told = vi.fn();
    const { container } = render(<StaffingChart scenario={scenario} operations={none} onChanges={told} width={538} />);
    // 400 px for 4 hours: 25 px is a quarter of an hour.
    const drag = (sel: string, dx: number) => {
      const el = container.querySelector(`[data-person="team/person/0"] ${sel}`)!;
      fireEvent.pointerDown(el, { clientX: 100 });
      fireEvent.pointerMove(el, { clientX: 100 + dx });
      fireEvent.pointerUp(el, { clientX: 100 + dx });
    };
    const last = () => told.mock.lastCall![0][0].shifts;
    drag('rect', 52);
    expect(last()).toEqual([[5400, 12_600]]);
    drag('rect', -1000);
    expect(last()).toEqual([[0, 7200]]);
    drag('[data-end="to"]', 25);
    expect(last()).toEqual([[0, 8100]]);
    drag('[data-end="to"]', -1000);
    expect(last()).toEqual([[0, 900]]);
  });

  it('shortens someone who is always there from the end of the day shown', () => {
    const told = vi.fn();
    render(<StaffingChart scenario={site()} operations={none} onChanges={told} />);
    fireEvent.keyDown(bar(/team\/person\/0, 0:00 to 24:00/), { key: 'ArrowLeft', shiftKey: true });
    expect(told).toHaveBeenLastCalledWith([{ hours: 'team/person/0', shifts: [[0, 13_500]] }]);
  });

  it('keeps two shifts of one person apart, and moves one over midnight', () => {
    const told = vi.fn();
    render(<StaffingChart scenario={{ ...site([[0, 3600], [4500, 7200]]), duration: 86_400 }} operations={none} onChanges={told} />);
    fireEvent.keyDown(bar(/person\/0, 0:00 to 1:00/), { key: 'ArrowRight', shiftKey: true });
    expect(told).toHaveBeenLastCalledWith([{ hours: 'team/person/0', shifts: [[0, 4500], [4500, 7200]] }]);
    fireEvent.keyDown(bar(/person\/0, 0:00 to 1:15/), { key: 'ArrowRight', shiftKey: true });
    expect(told).toHaveBeenCalledTimes(1);
    cleanup();
    render(<StaffingChart scenario={{ ...site([[79_200, 21_600]]), duration: 86_400 }} operations={none} onChanges={told} />);
    fireEvent.keyDown(bar(/person\/0, 22:00 to 6:00/), { key: 'ArrowRight' });
    expect(told).toHaveBeenLastCalledWith([{ hours: 'team/person/0', shifts: [[80_100, 22_500]] }]);
  });

  /** A result whose figures are all different. */
  const result: StaffingResult = {
    differences: [{ kpi: 'Done', n: 2, base: { mean: 122 }, variant: { mean: 152 }, diff: { mean: 30, low: 28, high: 32, sd: 1 }, significant: true }] as Loose,
    before: [{ id: 'team', kind: 'crew', size: 3, hours: [0, 1, 2, 3].map((i) => ({ from: i * 3600, to: (i + 1) * 3600, needed: 2, possible: 1, done: 1, carried: 0, short: { share: 0, low: 0, high: 0 } })) }],
    after: [{ id: 'team', kind: 'crew', size: 3, hours: [0, 1, 2, 3].map((i) => ({ from: i * 3600, to: (i + 1) * 3600, needed: i === 1 ? 4 : 2, possible: 3, done: 1, carried: 0, short: { share: 0, low: 0, high: 0 } })) }],
  };

  it('shows the figures before and after, and the work needed and possible', async () => {
    const { container } = render(<StaffingChart scenario={scenario} operations={none} compare={() => Promise.resolve(result)} />);
    await waitFor(() => expect(screen.getByText('Work needed')).toBeTruthy());
    fireEvent.keyDown(bar(/person\/1/), { key: 'ArrowRight' });
    await waitFor(() => expect(screen.getByRole('row', { name: /^Done/ })).toBeTruthy());
    const cells = [...screen.getByRole('row', { name: /^Done/ }).querySelectorAll('td')].map((c) => c.textContent);
    expect(cells).toEqual(['122', '152', '+30 (+28 – +32) more than chance']);
    const chart = screen.getByRole('img', { name: /^team: 0:00 Work needed 2.0, Possible 3.0; 1:00 Work needed 4.0/ });
    // From the bottom line (0) to the top of the scale, which is the most: 4 hours.
    const y0 = Number(chart.querySelector('line')!.getAttribute('y1'));
    const y4 = Number(chart.querySelector('text')!.getAttribute('y')) - 4;
    const heights = (d: string) => [...d.matchAll(/[ML][\d.]+,([\d.]+)/g)].map((m) => Math.round((4 * (Number(m[1]) - y0)) / (y4 - y0)));
    const lines = [...chart.querySelectorAll('path')].map((p) => heights(p.getAttribute('d')!));
    expect(lines).toEqual([Array(8).fill(1), Array(8).fill(3), [2, 2, 4, 4, 2, 2, 2, 2]]);
    // The same colour in the key as on the chart.
    const key = (text: string) => container.querySelector<HTMLElement>(`section > div span > span[aria-hidden]`) && [...container.querySelectorAll('span')].find((s) => s.textContent === text && s.querySelector('[aria-hidden]'))!.querySelector<HTMLElement>('[aria-hidden]')!.style.borderTopColor;
    const colour = (hex: string) => {
      const el = document.createElement('i');
      el.style.color = hex;
      return el.style.color;
    };
    expect(key('Work needed')).toBe(colour(chart.querySelectorAll('path')[2]!.getAttribute('stroke')!));
    expect(key('Possible')).toBe(colour(chart.querySelectorAll('path')[1]!.getAttribute('stroke')!));
  });

  it('shows no figures of earlier changes after a comparison that failed', async () => {
    const compare = vi.fn((..._: Loose[]): Promise<StaffingResult> => Promise.resolve(result));
    render(<StaffingChart scenario={scenario} operations={none} compare={compare} />);
    await waitFor(() => expect(screen.getByText('Work needed')).toBeTruthy());
    fireEvent.keyDown(bar(/person\/1/), { key: 'ArrowRight' });
    await waitFor(() => expect(screen.getByRole('row', { name: /^Done/ })).toBeTruthy());
    compare.mockImplementation(() => Promise.reject(new Error('boom')));
    fireEvent.keyDown(bar(/person\/1/), { key: 'ArrowRight' });
    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('boom'));
    expect(screen.queryByRole('row', { name: /^Done/ })).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
    compare.mockImplementation(() => Promise.resolve(result));
    fireEvent.keyDown(bar(/person\/1/), { key: 'ArrowRight' });
    await waitFor(() => expect(screen.getByRole('row', { name: /^Done/ })).toBeTruthy());
  });

  it('tells no changes before there are any, in StrictMode either', () => {
    const told = vi.fn();
    render(
      <StrictMode>
        <StaffingChart scenario={scenario} operations={none} onChanges={told} />
      </StrictMode>,
    );
    expect(told).not.toHaveBeenCalled();
    fireEvent.keyDown(bar(/person\/1/), { key: 'ArrowRight' });
    expect(told.mock.calls).toEqual([[[{ hours: 'team/person/1', shifts: [[4500, 11_700]] }]]]);
  });

  it('says why a comparison failed', async () => {
    const compare = () => Promise.reject(new Error('out of memory'));
    render(<StaffingChart scenario={scenario} operations={none} compare={compare} />);
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('It couldn\'t be tried: out of memory'));
  });
});
