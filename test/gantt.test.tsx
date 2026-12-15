// @vitest-environment jsdom
// <GanttChart>: rows and segments, legend and labels, keyboard moves and
// announcements, zoom, the table view, the "now" line, strings and checks.
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Simulation, Station, recordStates, vec3, type StateLog } from '../src/core/index.js';
import { GanttChart, type ViewLike } from '../src/react/index.js';

afterEach(cleanup);

const log: StateLog = {
  from: 0,
  to: 100,
  resources: ['pick1', 'amr/vehicle/0'],
  segments: [
    { resource: 'pick1', state: 'starved', from: 0, to: 10 },
    { resource: 'pick1', state: 'busy', from: 10, to: 60 },
    { resource: 'pick1', state: 'down', from: 60, to: 100 },
    { resource: 'amr/vehicle/0', state: 'idle', from: 0, to: 30 },
    { resource: 'amr/vehicle/0', state: 'travel', from: 30, to: 100 },
  ],
  dropped: 0,
  summary: [],
};
log.summary = [
  { resource: 'pick1', time: { busy: 50, blocked: 0, travel: 0, starved: 10, off: 0, idle: 0, down: 40 }, share: { busy: 0.5, blocked: 0, travel: 0, starved: 0.1, off: 0, idle: 0, down: 0.4 } },
  { resource: 'amr/vehicle/0', time: { busy: 0, blocked: 0, travel: 70, starved: 0, off: 0, idle: 30, down: 0 }, share: { busy: 0, blocked: 0, travel: 0.7, starved: 0, off: 0, idle: 0.3, down: 0 } },
];

const chart = (c: HTMLElement) => c.querySelector('svg[role="application"]') as SVGSVGElement;
const live = (c: HTMLElement) => c.querySelector('[aria-live="polite"]')!.textContent;
const active = (c: HTMLElement) => c.querySelector('rect[stroke-width="2"]')?.parentElement?.getAttribute('data-state');

describe('<GanttChart>', () => {
  it('draws a row per resource, a bar per segment, a legend and text labels', () => {
    const { container, getByText } = render(<GanttChart log={log} />);
    const svg = chart(container);
    expect(svg.querySelectorAll('[data-row]')).toHaveLength(2);
    expect(svg.querySelectorAll('[data-state]')).toHaveLength(5);
    expect(svg.querySelector('[data-row="pick1"] [data-state="busy"] rect')!.getAttribute('fill')).toContain('--of3d-state-busy');
    // Legend: the states present, in the fixed order.
    const legend = [...container.querySelectorAll('ul li')].map((li) => li.textContent);
    expect(legend).toEqual(['Busy', 'Travel', 'Starved', 'Idle', 'Down']);
    // Wide segments carry their state's name, so colour is not the only cue.
    expect([...svg.querySelectorAll('[data-row="pick1"] text')].map((x) => x.textContent)).toContain('Busy');
    expect(getByText('Resource states')).toBeTruthy();
  });

  it('moves with the arrow keys and announces the segment on Enter', () => {
    const onSelect = vi.fn();
    const { container } = render(<GanttChart log={log} onSelect={onSelect} />);
    const svg = chart(container);
    fireEvent.focus(svg);
    fireEvent.keyDown(svg, { key: 'ArrowRight' }); // first press picks the first segment
    expect(active(container)).toBe('starved');
    fireEvent.keyDown(svg, { key: 'ArrowRight' });
    expect(active(container)).toBe('busy');
    fireEvent.keyDown(svg, { key: 'Enter' });
    expect(live(container)).toBe('pick1: Busy from 00:00:10 to 00:01:00, 50 s');
    expect(onSelect).toHaveBeenCalledWith(log.segments[1]);
    // Down to the vehicle: the segment at the same time (mid of 10–60 is 35: travel).
    fireEvent.keyDown(svg, { key: 'ArrowDown' });
    expect(active(container)).toBe('travel');
    fireEvent.keyDown(svg, { key: 'Home' });
    expect(active(container)).toBe('idle');
    fireEvent.keyDown(svg, { key: 'ArrowUp' }); // mid of idle 0–30 is 15: busy
    expect(active(container)).toBe('busy');
    fireEvent.keyDown(svg, { key: 'End' });
    expect(active(container)).toBe('down');
    fireEvent.keyDown(svg, { key: 'ArrowRight' }); // stays on the last one
    expect(active(container)).toBe('down');
    // The tooltip follows the keyboard while focused.
    expect(container.querySelector('[role="tooltip"]')!.textContent).toContain('Down');
    fireEvent.keyDown(svg, { key: 'Escape' });
    expect(active(container)).toBeUndefined();
  });

  it('zooms and pans the time axis, and resets', () => {
    const { container, getByLabelText, getByText } = render(<GanttChart log={log} width={530} labelWidth={130} />);
    const svg = chart(container);
    const busyWidth = () => Number(svg.querySelector('[data-row="pick1"] [data-state="busy"] rect')!.getAttribute('width'));
    const before = busyWidth();
    fireEvent.click(getByLabelText('Zoom in'));
    expect(busyWidth()).toBeGreaterThan(before);
    fireEvent.keyDown(svg, { key: '0' });
    expect(busyWidth()).toBeCloseTo(before, 6);
    fireEvent.keyDown(svg, { key: '+' });
    fireEvent.keyDown(svg, { key: '+' });
    expect(busyWidth()).toBeGreaterThan(before);
    // Drag to the left: later times come into view.
    const firstTick = () => svg.querySelector('g > line + text')!.textContent;
    const t0 = firstTick();
    fireEvent.pointerDown(svg, { clientX: 300, pointerId: 1, buttons: 1 });
    fireEvent.pointerMove(svg, { clientX: 200, pointerId: 1, buttons: 1 });
    fireEvent.pointerUp(svg, { pointerId: 1 });
    expect(firstTick()).not.toBe(t0);
    fireEvent.click(getByText('Whole run'));
    expect(busyWidth()).toBeCloseTo(before, 6);
  });

  it('zooms with the wheel around the pointer', () => {
    const { container } = render(<GanttChart log={log} />);
    const svg = chart(container);
    const n = () => svg.querySelectorAll('[data-state]').length;
    const ev = new WheelEvent('wheel', { deltaY: -100, clientX: 140, bubbles: true, cancelable: true });
    for (let i = 0; i < 12; i++) act(() => void svg.dispatchEvent(ev));
    expect(ev.defaultPrevented).toBe(true);
    // Zoomed in near t = 0: segments far from it are out of the window.
    expect(n()).toBeLessThan(5);
  });

  it('has a table of time and share per state, shown on request', () => {
    const { container, getByText } = render(<GanttChart log={log} />);
    const table = container.querySelector('table')!;
    expect(table.querySelector('caption')!.textContent).toContain('2 resources');
    const cells = [...table.querySelectorAll('tbody tr')[0]!.querySelectorAll('th, td')].map((x) => x.textContent);
    expect(cells[0]).toBe('pick1');
    expect(cells[1]).toBe('50 s (50%)');
    expect(cells.at(-1)).toBe('40 s (40%)');
    fireEvent.click(getByText('Table'));
    expect(chart(container)).toBeNull();
    expect(table.getAttribute('style') ?? '').not.toContain('clip');
  });

  it('draws a "now" line at a given time or at the view’s time', () => {
    const { container, rerender } = render(<GanttChart log={log} now={42} />);
    expect(container.querySelector('[data-now]')!.getAttribute('data-now')).toBe('42');
    const frames: (() => void)[] = [];
    const view = { time: 77, on: (e: string, fn: () => void) => (e === 'frame' ? (frames.push(fn), () => {}) : () => {}) } as unknown as ViewLike;
    rerender(<GanttChart log={log} now="view" view={view} />);
    expect(container.querySelector('[data-now]')!.getAttribute('data-now')).toBe('77');
  });

  it('takes translated strings and checks its props', () => {
    const { container, getByText } = render(<GanttChart log={log} strings={{ title: 'Ressourcen', states: { busy: 'Belegt' } as never, segment: (r, s) => `${r} ${s}` }} />);
    expect(getByText('Ressourcen')).toBeTruthy();
    expect([...container.querySelectorAll('ul li')].map((li) => li.textContent)).toContain('Belegt');
    const svg = chart(container);
    fireEvent.keyDown(svg, { key: 'ArrowRight' });
    fireEvent.keyDown(svg, { key: 'ArrowRight' });
    fireEvent.keyDown(svg, { key: 'Enter' });
    expect(live(container)).toBe('pick1 Belegt');
    expect(() => render(<GanttChart log={log} strings={{ title: 3 as never }} />)).toThrow(/strings.title must be text/);
    expect(() => render(<GanttChart log={null as never} />)).toThrow(TypeError);
    expect(() => render(<GanttChart log={log} width={-1} />)).toThrow(RangeError);
    expect(() => render(<GanttChart log={log} theme={'sepia' as never} />)).toThrow(RangeError);
  });

  it('uses the dark colours with theme="dark", and says when segments were dropped', () => {
    const { container } = render(<GanttChart log={{ ...log, dropped: 12 }} theme="dark" />);
    expect(container.querySelector('[data-state="busy"] rect')!.getAttribute('fill')).toBe('var(--of3d-state-busy, #338ced)');
    expect(container.textContent).toContain('The oldest 12 segments were dropped');
  });

  it('renders a live recorder log', () => {
    const sim = new Simulation({ seed: 1, dt: 0.25 });
    const st = new Station(sim, { id: 'st', position: vec3(0, 0, 0), processTime: 10 });
    sim.at(5, () => st.accept(sim.createLoad()));
    const rec = recordStates(sim);
    sim.run(30);
    const { container } = render(<GanttChart log={rec.log()} />);
    expect([...container.querySelectorAll('[data-state]')].map((g) => g.getAttribute('data-state'))).toEqual(['starved', 'busy', 'starved']);
  });
});
