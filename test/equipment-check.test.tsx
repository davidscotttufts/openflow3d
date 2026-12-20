// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Box3, BoxGeometry, Mesh, Vector3 } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runOperations } from '../src/operations/index.js';
import { EquipmentCheck } from '../src/operations/react/index.js';
import { EquipmentViewer, POINT_COLORS, equipmentModel } from '../src/operations/three.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
afterEach(cleanup);

const scenario: Loose = {
  version: 1,
  nodes: [
    { type: 'fleet', id: 'lifts', kind: 'forklift', vehicles: 2, waypoints: { a: [0, 0, 0], b: [30, 0, 10] }, lanes: [['a', 'b']], pickups: [{ id: 'p', at: 'a' }], dropoffs: [{ id: 'd', at: 'b', output: 'out' }] },
    { type: 'station', id: 'desk', position: [5, 0.8, 5], yaw: 90, processTime: 10, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
};
const site = () => runOperations(scenario, { operations: 1 }, { duration: 60 }).built;
const renderer = (): Loose => ({ domElement: document.createElement('canvas'), setPixelRatio() {}, setSize() {}, render: vi.fn(), dispose: vi.fn() });
const points = [
  { at: [1, 0, 0.5] as const, text: 'Forks', help: 'No bends.' },
  { at: [0, 0.2, 0] as const, text: 'Left tyre' },
];

describe('equipmentModel', () => {
  it('gives one vehicle of a fleet, at the origin, its front along +x, without the lanes', () => {
    const { object, free } = equipmentModel(site(), 'lifts/vehicle/1');
    const b = new Box3().setFromObject(object);
    const size = b.getSize(new Vector3());
    expect(size.x).toBeGreaterThan(size.z);
    expect(size.x).toBeLessThan(4);
    expect(b.min.y).toBeCloseTo(0, 6);
    expect(b.getCenter(new Vector3()).x).toBeCloseTo(0, 6);
    free();
  });

  it('turns equipment back to face +x', () => {
    const built = site();
    const turned = new Box3().setFromObject(equipmentModel(built, 'desk').object).getSize(new Vector3());
    const straight = new Box3()
      .setFromObject(equipmentModel(runOperations({ ...scenario, nodes: scenario.nodes.map((n: Loose) => (n.id === 'desk' ? { ...n, yaw: 0 } : n)) }, { operations: 1 }, { duration: 60 }).built, 'desk').object)
      .getSize(new Vector3());
    expect(turned.x).toBeCloseTo(straight.x, 3);
    expect(turned.z).toBeCloseTo(straight.z, 3);
  });

  it('names what is not there', () => {
    expect(() => equipmentModel(site(), 'lifts/vehicle/9')).toThrow(/no vehicle "lifts\/vehicle\/9"/);
    expect(() => equipmentModel(site(), 'crane')).toThrow(/no equipment "crane"/);
    expect(() => equipmentModel(site(), 'out')).toThrow(/nothing draws "out"/);
  });
});

describe('EquipmentViewer', () => {
  const make = (over: Loose = {}) => {
    const container = document.createElement('div');
    const object = new Mesh(new BoxGeometry(2, 1, 1));
    const v = new EquipmentViewer({ container, object, points, renderer: renderer(), reducedMotion: true, ...over });
    return { v, container, dots: [...container.querySelectorAll('button')] };
  };

  it('looks from the side of a point, so that its number is in front', () => {
    const { v, dots } = make();
    // From the front and the right: the left tyre, at the back, is hidden.
    expect(dots.map((d) => d.style.opacity)).toEqual(['1', '0.35']);
    v.look(1);
    expect(v.camera.position.x).toBeLessThan(0);
    expect(v.camera.position.z).toBeLessThan(0);
    expect(dots[1]!.getAttribute('aria-current')).toBe('true');
    v.look(-1);
    expect(dots[1]!.style.opacity).toBe('1');
    v.dispose();
  });

  it('checks its points and cleans up', () => {
    expect(() => make({ points: [{ at: [2, 0, 0], text: 'x' }] })).toThrow(/points\[0\]\.at must be three shares/);
    const { v, container } = make();
    expect(() => v.look(5)).toThrow(/no point 5/);
    v.dispose();
    v.dispose();
    expect(container.childElementCount).toBe(0);
  });
});

describe('<EquipmentCheck>', () => {
  const built = site();

  it('pairs the list with the numbers, and tells what was found', () => {
    const onFound = vi.fn();
    const { container } = render(<EquipmentCheck site={built} what="lifts/vehicle/0" points={points} onFound={onFound} makeRenderer={renderer} />);
    expect(screen.getByRole('status').textContent).toBe('0 of 2 checked');
    fireEvent.click(screen.getByRole('button', { name: '1: OK' }));
    fireEvent.click(screen.getByRole('button', { name: '2: Fault' }));
    expect(onFound).toHaveBeenLastCalledWith({ 0: 'ok', 1: 'fault' });
    expect(screen.getByRole('status').textContent).toBe('2 of 2 checked, 1 fault');
    const dot = screen.getByRole('button', { name: '2: Left tyre' });
    const css = (n: number) => `rgb(${n >> 16}, ${(n >> 8) & 255}, ${n & 255})`;
    // The numbers on the model have the colours of what was found.
    expect([screen.getByRole('button', { name: '1: Forks' }), dot].map((d) => d.style.background)).toEqual([css(POINT_COLORS.ok), css(POINT_COLORS.fault)]);
    expect(dot.getAttribute('aria-current')).toBe('true');
    // Pressed again: not checked.
    fireEvent.click(screen.getByRole('button', { name: '2: Fault' }));
    expect(onFound).toHaveBeenLastCalledWith({ 0: 'ok' });
    expect(dot.style.background).toBe(css(POINT_COLORS.none));
    // A number on the model chooses its line.
    fireEvent.click(screen.getByRole('button', { name: '1: Forks' }));
    expect(container.querySelector('li [aria-current="true"]')!.textContent).toContain('Forks');
  });

  it('keeps what was found on one machine apart from another, and from another list', () => {
    const ui = (what: string, list = points) => <EquipmentCheck site={built} what={what} points={list} makeRenderer={renderer} />;
    const status = () => screen.getByRole('status').textContent;
    const { rerender } = render(ui('lifts/vehicle/0'));
    fireEvent.click(screen.getByRole('button', { name: '1: OK' }));
    fireEvent.click(screen.getByRole('button', { name: '2: Fault' }));
    expect(status()).toBe('2 of 2 checked, 1 fault');
    rerender(ui('lifts/vehicle/1'));
    expect(status()).toBe('0 of 2 checked');
    expect(screen.getByRole('button', { name: '2: Fault' }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: '1: OK' }));
    expect(status()).toBe('1 of 2 checked');
    rerender(ui('lifts/vehicle/0', [{ at: [1, 0, 0.5], text: 'Horn', help: 'Sounds.' }, points[1]!]));
    expect(status()).toBe('0 of 2 checked');
    // Back at the first: as it was left.
    rerender(ui('lifts/vehicle/0', [...points]));
    expect(status()).toBe('2 of 2 checked, 1 fault');
  });

  it('shows what it is given, and keeps the model when only that changes', () => {
    const makeRenderer = vi.fn(renderer);
    const ui = (found: Loose) => <EquipmentCheck site={built} what="lifts/vehicle/0" points={[...points]} found={found} makeRenderer={makeRenderer} />;
    const { rerender } = render(ui({}));
    fireEvent.click(screen.getByRole('button', { name: '1: OK' }));
    expect(screen.getByRole('status').textContent).toBe('0 of 2 checked');
    rerender(ui({ 0: 'ok' }));
    expect(screen.getByRole('status').textContent).toBe('1 of 2 checked');
    expect(makeRenderer).toHaveBeenCalledTimes(1);
  });

  it('works as a list where there is no 3D', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<EquipmentCheck site={built} what="lifts/vehicle/0" points={points} />);
    expect(screen.getByText(/can't be shown on this device/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '1: OK' }));
    expect(screen.getByRole('status').textContent).toBe('1 of 2 checked');
    quiet.mockRestore();
  });
});
