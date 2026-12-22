// @vitest-environment jsdom
// The door board and truck lists show a LiveSite: the site as the feed tells it, not a run.
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { LiveSite } from '../src/operations/index.js';
import { DoorBoard, StockView, TruckLists } from '../src/operations/react/index.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
// A path, not a URL: jsdom has its own URL.
const { dirname, join } = await mod('node:path');
const { fileURLToPath } = await mod('node:url');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (f: string): string => readFileSync(join(root, f), 'utf8');
const SCENARIO = JSON.parse(read('examples/operations/forklift-dock.json'));
const OPS = JSON.parse(read('examples/operations/forklift-dock-operations.json'));

afterEach(cleanup);

describe('screens of a live site', () => {
  it('the door board and truck lists follow the feed', () => {
    const live = new LiveSite(SCENARIO, OPS);
    let seq = 0;
    const feed = (m: Record<string, unknown>) => live.feed({ source: 'yard', seq: seq++, ...m });
    feed({ t: 1300, kind: 'truck.arrived', truck: 'R01' });
    feed({ t: 1400, kind: 'truck.at-door', truck: 'R01', door: 'door-1' });
    feed({ t: 1900, kind: 'truck.progress', truck: 'R01', unloaded: 15 });
    feed({ t: 2000, kind: 'truck.arrived', truck: 'R02' });
    const ui = () => (
      <>
        <DoorBoard site={() => live.site} />
        <TruckLists site={() => live.site} />
      </>
    );
    const { rerender } = render(ui());
    const board = screen.getByRole('region', { name: 'Doors' });
    expect(within(board).getByText(/Unloading · R01/)).toBeTruthy();
    expect(within(board).getByText('15 of 22 loads')).toBeTruthy();
    const lists = screen.getByRole('region', { name: 'Trucks' });
    expect(within(lists).getAllByText(/Waiting for a door/).length).toBe(1);
    expect(within(lists).getAllByText(/At the door/).length).toBe(1);
    act(() => {
      feed({ t: 2300, kind: 'truck.departed', truck: 'R01' });
      feed({ t: 2400, kind: 'truck.at-door', truck: 'R02', door: 'door-1' });
    });
    rerender(ui());
    expect(within(board).getByText(/Unloading · R02/)).toBeTruthy();
    expect(within(board).queryByText(/R01/)).toBeNull();
    expect(within(lists).getByText(/Left 0:38/)).toBeTruthy();
    expect(within(lists).queryByText(/Waiting for a door/)).toBeNull();
  });

  it('the stock view shows the stock the feed tells of', () => {
    const g2p = JSON.parse(read('examples/scenarios/goods-to-person.json'));
    const live = new LiveSite(g2p, { operations: 1 }, { stock: { aisle: { 'SKU-A': 4 } } });
    const { container } = render(<StockView site={() => live.site} item="SKU-A" />);
    expect(container.textContent).toMatch(/SKU-A: 4 in stock, in 1 aisle/);
  });
});
