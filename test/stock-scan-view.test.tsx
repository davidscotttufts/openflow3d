// @vitest-environment jsdom
// A stock scan on the screen: <StockScanView>, and in 3D: scanColors and scanMarkers.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { InstancedMesh } from 'three';
import { Color, Vector3 } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StorageAisle } from '../src/core/index.js';
import { SCAN_STATUSES, checkStockScan, operationsTimeline } from '../src/operations/index.js';
import { StockScanView } from '../src/operations/react/index.js';
import { SCAN_COLORS, STOCK_COLORS } from '../src/operations/stock-look.js';
import { scanColors, scanMarkers } from '../src/operations/three.js';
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

const site: Loose = { version: 1, seed: 2, duration: 600, nodes: [{ type: 'aisle', id: 'a1', position: [0, 0, 0], levels: 2, bays: 3, output: 'out', fill: { count: 6, skus: 6 } }, { type: 'sink', id: 'out' }] };
const timeline = () => operationsTimeline(site, { operations: 1 });
const built = timeline().context;
const aisle = built.nodes.get('a1') as StorageAisle;
/** Location code of a slot (a1, 3 bays, one deep). */
const code = (slot: number) => `a1-${(slot % 3) + 1}-${Math.floor(slot / 6) + 1}-${(Math.floor(slot / 3) % 2) + 1}`;
const full = aisle.slots.map((l, i) => (l ? i : -1)).filter((i) => i >= 0);
const empty = aisle.slots.map((l, i) => (l ? -1 : i)).filter((i) => i >= 0);
const sku = (slot: number) => aisle.slots[slot]!.data.sku as string;
// The first full place is read right, the second as another item, the third empty; an empty one is seen full;
// the rest of the full ones are read right and the other empty ones aren't read.
const rows = [
  `${code(full[0]!)},${sku(full[0]!)},,https://img.example.invalid/a.jpg`,
  `${code(full[1]!)},OTHER,,`,
  `${code(full[2]!)},EMPTY,,`,
  `${code(empty[0]!)},STRAY,0.9,`,
  ...full.slice(3).map((s) => `${code(s)},${sku(s)},,`),
];
const scan = checkStockScan(built, `location,sku,confidence,image\n${rows.join('\n')}`);

describe('<StockScanView>', () => {
  it('shows the accuracy, a box per place in the colour of its status, and the places to look at', () => {
    render(<StockScanView scan={scan} />);
    expect(screen.getByRole('status').textContent).toBe(`Location accuracy ${((100 * 4) / 7).toFixed(1)}%, item accuracy ${((100 * 4) / 8).toFixed(1)}%, units ${((100 * 2) / 6).toFixed(1)}%, of 7 places counted`);
    const box = (slot: number) => document.querySelector(`rect[data-location="${code(slot)}"]`)!;
    expect(box(full[1]!).getAttribute('data-status')).toBe('wrong-item');
    expect(box(full[1]!).getAttribute('fill')).toBe(`#${SCAN_COLORS['wrong-item'].toString(16).padStart(6, '0')}`);
    expect(box(full[2]!).getAttribute('data-status')).toBe('empty-but-booked');
    expect(box(empty[0]!).getAttribute('data-status')).toBe('occupied-but-empty');
    expect(box(full[0]!).getAttribute('fill')).toBe(`#${SCAN_COLORS.match.toString(16).padStart(6, '0')}`);
    expect(box(empty[1]!).getAttribute('data-status')).toBe('not-scanned');
    expect(document.querySelectorAll('rect[data-location]')).toHaveLength(12);
    const list = screen.getByRole('list');
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      `${code(full[1]!)} Wrong item: book ${sku(full[1]!)} × 1; scan OTHER × 1`,
      `${code(full[2]!)} Empty, but booked: book ${sku(full[2]!)} × 1; scan empty`,
      `${code(empty[0]!)} Occupied, booked empty: book empty; scan STRAY × 1`,
    ]);
  });

  it('fades the statuses filtered out, and says so', () => {
    const onShow = vi.fn();
    render(<StockScanView scan={scan} onShow={onShow} />);
    fireEvent.click(screen.getByRole('checkbox', { name: /Wrong item 1/ }));
    expect(onShow).toHaveBeenLastCalledWith(SCAN_STATUSES.filter((s) => s !== 'wrong-item'));
    const box = document.querySelector(`rect[data-location="${code(full[1]!)}"]`)!;
    expect(box.getAttribute('fill')).toBe('#f3f4f6');
    expect(screen.getByRole('list').textContent).not.toMatch(/Wrong item/);
    // Shown from outside.
    cleanup();
    render(<StockScanView scan={scan} show={['empty-but-booked']} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(document.querySelector(`rect[data-location="${code(full[0]!)}"]`)!.getAttribute('fill')).toBe('#f3f4f6');
  });

  it('shows the scan and book of a place clicked, the image only as text', () => {
    const onLocation = vi.fn();
    render(<StockScanView scan={scan} onLocation={onLocation} />);
    fireEvent.click(document.querySelector(`rect[data-location="${code(full[1]!)}"]`)!);
    expect(onLocation).toHaveBeenLastCalledWith(expect.objectContaining({ location: code(full[1]!), status: 'wrong-item' }));
    const d = screen.getByRole('region', { name: code(full[1]!) });
    expect(within(d).getAllByRole('row').map((r) => r.textContent)).toEqual(['ItemBookScanPallet or tote', 'OTHER01', `${sku(full[1]!)}10`]);
    fireEvent.click(within(d).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('region', { name: code(full[1]!) })).toBeNull();
    // From the list, and with an image reference: written out, never loaded.
    render(<StockScanView scan={scan} location={code(full[0]!)} />);
    expect(screen.getByRole('region', { name: code(full[0]!) }).textContent).toMatch(/Images \(not loaded\): https:\/\/img\.example\.invalid\/a\.jpg/);
    expect(document.querySelector('img')).toBeNull();
    fireEvent.click(screen.getAllByRole('button', { name: code(empty[0]!) })[0]!);
    expect(screen.getAllByRole('region', { name: code(empty[0]!) }).length).toBeGreaterThan(0);
  });

  it('offers a what-if from the scan only when asked, and checks its prop', () => {
    const onAdopt = vi.fn();
    render(<StockScanView scan={scan} />);
    expect(screen.queryByRole('button', { name: 'Start a what-if from the scan' })).toBeNull();
    cleanup();
    render(<StockScanView scan={scan} onAdopt={onAdopt} strings={{ adopt: 'From the scan' }} />);
    fireEvent.click(screen.getByRole('button', { name: 'From the scan' }));
    expect(onAdopt).toHaveBeenCalledOnce();
    expect(screen.getByText('A run from the scanned stock is a what-if, not the book.')).toBeTruthy();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => render(<StockScanView scan={{} as Loose} />)).toThrow(/scan must be what reconcileStock gives/);
  });
});

describe('scanColors', () => {
  it('colours each load by its place, faded when its status is not shown', () => {
    const c = scanColors(scan);
    expect(c(aisle.slots[full[1]!]!)).toBe(SCAN_COLORS['wrong-item']);
    expect(c(aisle.slots[full[0]!]!)).toBe(SCAN_COLORS.match);
    expect(c(aisle.slots[full[2]!]!)).toBe(SCAN_COLORS['empty-but-booked']);
    let show: Loose = ['wrong-item'];
    const f = scanColors(scan, () => show);
    expect(f(aisle.slots[full[1]!]!)).toBe(SCAN_COLORS['wrong-item']);
    expect(f(aisle.slots[full[0]!]!)).toBe(STOCK_COLORS.faded);
    show = ['nope'];
    expect(() => f(aisle.slots[full[0]!]!)).toThrow(/"nope" is not a status/);
    expect(() => scanColors({} as Loose)).toThrow(/give what reconcileStock gives/);
  });
});

describe('scanMarkers', () => {
  const view = () => {
    const canvas = document.createElement('canvas');
    // jsdom has no pointer capture, which the camera controls take on a press.
    Object.assign(canvas, { setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false });
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} });
    const renderer = { domElement: canvas, setPixelRatio() {}, setSize() {}, render() {}, dispose() {}, shadowMap: {}, info: { render: { calls: 0, triangles: 0 } } };
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { value: 800 });
    Object.defineProperty(container, 'clientHeight', { value: 600 });
    const v = new FlowView({ container, source: timeline(), renderer: renderer as never, autoplay: false });
    views.push(v);
    return v;
  };
  const boxes = (v: FlowView) => v.scene.getObjectByName('stock-scan') as InstancedMesh | undefined;

  it('draws a box round each place to look at, in its colour, also where no load is', () => {
    const v = view();
    const m = scanMarkers(v, scan);
    expect(m.show).toBeNull();
    const mesh = boxes(v)!;
    expect(mesh.count).toBe(3);
    const colours = Array.from({ length: 3 }, (_, i) => {
      const c = new Color();
      mesh.getColorAt(i, c);
      return c.getHex();
    });
    expect(colours.sort()).toEqual([SCAN_COLORS['wrong-item'], SCAN_COLORS['empty-but-booked'], SCAN_COLORS['occupied-but-empty']].map((x) => new Color().setHex(x).getHex()).sort());
    m.setShow(['match']);
    expect(boxes(v)!.count).toBe(4);
    m.setShow([]);
    expect(boxes(v)).toBeUndefined();
    expect(() => m.setShow(['x' as Loose])).toThrow(/"x" is not a status/);
    m.dispose();
    expect(boxes(v)).toBeUndefined();
  });

  it('says which place was clicked', () => {
    const v = view();
    const onPick = vi.fn();
    const m = scanMarkers(v, scan, { onPick });
    // The place seen full that the book has empty: no load there, only its box.
    const slot = empty[0]!;
    const [x, y, z] = aisle.slotLocal(slot);
    const p = new Vector3(x, y + aisle.levelHeight * 0.42, z).project(v.camera);
    const at = [((p.x + 1) / 2) * 800, ((1 - p.y) / 2) * 600] as const;
    expect(m.pickAt(...at)?.location).toBe(code(slot));
    const canvas = v.renderer.domElement;
    canvas.dispatchEvent(new MouseEvent('pointerdown', { clientX: at[0], clientY: at[1] }) as PointerEvent);
    canvas.dispatchEvent(new MouseEvent('pointerup', { clientX: at[0], clientY: at[1] }) as PointerEvent);
    expect(onPick).toHaveBeenLastCalledWith(expect.objectContaining({ location: code(slot), status: 'occupied-but-empty' }));
    // A drag is not a click; nothing there is undefined.
    canvas.dispatchEvent(new MouseEvent('pointerdown', { clientX: 0, clientY: 0 }) as PointerEvent);
    canvas.dispatchEvent(new MouseEvent('pointerup', { clientX: 0, clientY: 0 }) as PointerEvent);
    expect(onPick).toHaveBeenLastCalledWith(undefined);
    onPick.mockClear();
    canvas.dispatchEvent(new MouseEvent('pointerdown', { clientX: 0, clientY: 0 }) as PointerEvent);
    canvas.dispatchEvent(new MouseEvent('pointerup', { clientX: 300, clientY: 300 }) as PointerEvent);
    expect(onPick).not.toHaveBeenCalled();
    // Each box, looked at straight on from outside the rack, is itself.
    for (const l of scan.exceptions) {
      const [x, y, z] = aisle.slotLocal(l.slot);
      const out = l.side === 'left' ? -4 : 4;
      v.setCamera({ x, y: y + 0.3, z: z + out }, { x, y: y + 0.3, z });
      expect(m.pickAt(400, 300)?.location).toBe(l.location);
    }
    m.dispose();
  });

  it('is checked', () => {
    const v = view();
    expect(() => scanMarkers({} as Loose, scan)).toThrow(/give a FlowView/);
    expect(() => scanMarkers(v, { ...scan, aisles: [{ id: 'zz', levels: 1, bays: 1, depth: 1 }] })).toThrow(/the view has no storage aisle "zz"/);
    expect(() => scanMarkers(v, scan, { onPick: 1 as Loose })).toThrow(/onPick must be a function/);
  });
});
