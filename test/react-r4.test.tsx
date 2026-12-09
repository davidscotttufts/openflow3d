// @vitest-environment jsdom
// React kit fixes from the fourth regrade: LineChart with non-finite or very long data,
// and prop checks in ScenarioSliders and CapacityCurve.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CapacityCurve, LineChart, ScenarioSliders } from '../src/react/index.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const path = (c: HTMLElement) => c.querySelector('path')!.getAttribute('d')!;
/** Every numeric attribute of every element in the chart. */
const numbers = (c: HTMLElement) =>
  [...c.querySelectorAll('*')].flatMap((el) => [...el.attributes].filter((a) => ['x1', 'x2', 'y1', 'y2', 'x', 'y', 'width', 'height'].includes(a.name)).map((a) => a.value));

describe('LineChart', () => {
  it('leaves NaN and infinite points out: a valid path with a gap, and a finite peak in the accessible name', () => {
    const { container } = render(<LineChart label="x" xs={[0, 1, 2, 3]} ys={[1, Number.NaN, 3, 2]} />);
    const d = path(container);
    expect(d).not.toMatch(/NaN|Infinity/);
    // A gap: the line starts again after the missing point.
    expect(d.match(/M/g)!.length).toBe(2);
    expect(screen.getByRole('img', { name: 'x: latest 2, peak 3' })).toBeTruthy();
    cleanup();
    const r2 = render(<LineChart label="y" xs={[0, 1, 2]} ys={[1, Infinity, 3]} />);
    expect(path(r2.container)).not.toMatch(/NaN|Infinity/);
    expect(numbers(r2.container).every((v) => Number.isFinite(Number(v)))).toBe(true);
    expect(screen.getByRole('img', { name: 'y: latest 3, peak 3' })).toBeTruthy();
  });

  it('a last value that is NaN: the summary reads the latest finite one', () => {
    render(<LineChart label="z" xs={[0, 1, 2]} ys={[4, 5, Number.NaN]} />);
    expect(screen.getByRole('img', { name: 'z: latest 5, peak 5' })).toBeTruthy();
  });

  it('only non-finite values: drawn as still collecting', () => {
    render(<LineChart label="w" xs={[0, 1, 2]} ys={[Number.NaN, Number.NaN, Infinity]} />);
    expect(screen.getByRole('img', { name: /w/ }).getAttribute('aria-label')).toMatch(/collecting/i);
  });

  it('200,000 points: no stack overflow, a path of about two points per pixel column, and the peak kept', () => {
    const n = 200_000;
    const xs = Array.from({ length: n }, (_, i) => i);
    const ys = Array.from({ length: n }, (_, i) => (i === 123_457 ? 1000 : i % 10));
    const { container } = render(<LineChart label="big" xs={xs} ys={ys} width={220} />);
    const d = path(container);
    const points = d.split(/[ML]/).filter(Boolean).length;
    expect(points).toBeLessThan(220 * 2 * 2 + 4);
    expect(points).toBeGreaterThan(220);
    // The spike is drawn at the top of the chart (y = pad top 6).
    expect(d).toMatch(/,6\.0/);
    expect(screen.getByRole('img', { name: 'big: latest 9, peak 1000' })).toBeTruthy();
  }, 60_000);

  it('a width or height that is not a number > 0 throws a RangeError naming it', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<LineChart label="x" xs={[0, 1]} ys={[1, 2]} width={Number.NaN} />)).toThrow(/<LineChart>: width must be a number of pixels > 0, got NaN/);
    expect(() => render(<LineChart label="x" xs={[0, 1]} ys={[1, 2]} height={0} />)).toThrow(/<LineChart>: height must be a number of pixels > 0, got 0/);
  });
});

describe('ScenarioSliders checks its parameters', () => {
  it('min > max, step 0 and a NaN value throw, naming the parameter', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = (params: object[], values: object = {}) => render(<ScenarioSliders params={params as never} values={values as never} onChange={() => {}} />);
    expect(() => r([{ key: 'rate', label: 'Rate', min: 10, max: 5 }])).toThrow(/<ScenarioSliders>: parameter "rate": max must be a finite number >= min \(10\), got 5/);
    expect(() => r([{ key: 'rate', label: 'Rate', min: 0, max: 5, step: 0 }])).toThrow(/parameter "rate": step must be a number > 0, got 0/);
    expect(() => r([{ key: 'rate', label: 'Rate', min: Number.NaN, max: 5 }])).toThrow(/parameter "rate": min must be a finite number, got NaN/);
    expect(() => r([{ key: 'rate', label: 'Rate', min: 0, max: 5 }], { rate: Number.NaN })).toThrow(/parameter "rate": its value must be a finite number, got NaN/);
    cleanup();
    r([{ key: 'rate', label: 'Rate', min: 0, max: 5, step: 0.5 }], { rate: 2 });
    expect(screen.getByRole('slider')).toBeTruthy();
  });
});

describe('CapacityCurve checks its result', () => {
  it('a result without points throws a TypeError saying what it needs', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<CapacityCurve result={{} as never} />)).toThrow(/<CapacityCurve>: result must be a capacitySweep result \(with points\), got an object/);
    expect(() => render(<CapacityCurve result={null as never} />)).toThrow(/got null/);
  });
});
