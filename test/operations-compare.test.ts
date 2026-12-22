import { afterEach, describe, expect, it } from 'vitest';
import { compareSites, operationsChecks } from '../src/operations/index.js';
import { breathe } from './helpers/yielding.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const mod = (name: string): Promise<Loose> => import(/* @vite-ignore */ name);
const { spawnSync } = await mod('node:child_process');
const { mkdtempSync, rmSync, writeFileSync } = await mod('node:fs');
const { tmpdir } = await mod('node:os');
const { join } = await mod('node:path');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const node = (globalThis as any).process.execPath as string;
afterEach(breathe);

const site: Loose = {
  version: 1,
  dt: 0.5,
  duration: 1200,
  nodes: [
    // 30 s a pallet (the default was 30 s until it became 60 s), so the unloading is over within the warm-up below.
    { type: 'dock', id: 'door', position: [0, 0, 0], mode: 'inbound', interval: 5000, output: 'belt', handlingTime: 30 },
    { type: 'dock', id: 'door2', position: [5, 0, 0], mode: 'inbound', interval: 5000, output: 'left', handlingTime: 30 },
    { type: 'track', id: 'belt', path: { start: [0, 0, 2], segments: [{ to: [0, 0, 8] }] }, exits: ['left'] },
    { type: 'sink', id: 'left' },
    { type: 'sink', id: 'right' },
    { type: 'crew', id: 'people', home: [20, 0, 0], size: 1 },
  ],
  kpis: [{ name: 'Received', count: 'left.consumed' }],
};
const ops = (loads: number, more: Loose = {}): Loose => ({
  operations: 1,
  docks: { door: { appointments: [{ id: 'T1', at: 60, loads, ...more }] } },
  kpis: [{ name: 'Trucks', count: 'door.trucks' }],
});
const reachable = (o: Loose) => operationsChecks(site, o).find((c) => c.name === 'reachable')!;

describe('operationsChecks', () => {
  it('follows what booked trucks bring', () => {
    expect(reachable(ops(3, { load: { dest: 'left' } })).status).toBe('pass');
    const bad = reachable(ops(3, { load: { dest: 'right' } }));
    expect(bad.status).toBe('fail');
    expect(bad.detail).toContain('T1\'s loads for "right" enter at "belt"');
    // Nothing is brought by a truck that only collects.
    expect(operationsChecks(site, ops(3)).map((c) => c.name)).toEqual(['reachable', 'time step']);
  });

  it('follows it from each door of a yard that the truck may go to', () => {
    const yard = (doors?: string[]): Loose => ({ operations: 1, yards: [{ id: 'yard', doors: ['door', 'door2'], appointments: [{ at: 10, loads: 1, load: { dest: 'right' }, ...(doors && { doors }) }] }] });
    expect(reachable(yard()).detail).toMatch(/yard\/1 at door's.*yard\/1 at door2's/);
    expect(reachable(yard(['door2'])).detail).not.toContain("at door's");
  });

  it('follows what becomes of picked orders', () => {
    const area = (dest: string): Loose => ({ operations: 1, pickAreas: [{ id: 'racks', position: [20, 0, 5], aisles: 1, bays: 4, crew: 'people', output: 'belt', load: { dest } }] });
    expect(reachable(area('left')).status).toBe('pass');
    expect(reachable(area('right')).detail).toContain('racks\'s loads for "right"');
  });

  it('refuses files that are not valid', () => {
    expect(() => operationsChecks(site, { operations: 1, docks: { nowhere: {} } })).toThrow(/nowhere/);
  });
});

describe('compareSites', () => {
  it('compares the KPIs of both files, pair by pair', () => {
    const r = compareSites([{ name: 'a', scenario: site, operations: ops(3) }, { name: 'b', scenario: site, operations: ops(5) }], { seeds: [1, 2] });
    expect(r).toMatchObject({ seeds: [1, 2], duration: 1200 });
    expect(r.results.map((x) => [x.name, ...x.differences.map((d) => [d.kpi, d.diff.mean])])).toEqual([['b', ['Received', 2], ['Trucks', 0]]]);
  });

  it('leaves the warm-up out of the KPIs of both files', () => {
    const both = [{ name: 'a', scenario: site, operations: ops(3) }, { name: 'b', scenario: site, operations: ops(5) }];
    const whole = compareSites(both, { seeds: [1, 2] }).results[0]!.differences;
    // 3 booked, and 26 on the truck that comes to door2 unbooked.
    expect(whole.map((d) => d.base.mean)).toEqual([29, 1]);
    const [received, trucks] = compareSites(both, { seeds: [1, 2], warmup: 1000 }).results[0]!.differences;
    expect([received!.base.mean, received!.variant.mean, trucks!.base.mean]).toEqual([0, 0, 0]);
  });

  it('says which site is wrong before it runs any', () => {
    const a = { name: 'a', scenario: site };
    expect(() => compareSites([a])).toThrow(/at least two/);
    expect(() => compareSites([a, a])).toThrow(/two sites are called "a"/);
    expect(() => compareSites([a, { name: 'b', scenario: site, operations: { operations: 9 } }])).toThrow(/compareSites: "b"/);
    expect(() => compareSites([{ name: 'n', scenario: { ...site, kpis: [] } }, a], { seeds: [1, 2] })).toThrow(/"n" has no KPIs/);
  });
});

describe('on the command line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'of3d-cmp-'));
  const put = (name: string, x: unknown) => {
    writeFileSync(join(dir, name), JSON.stringify(x));
    return join(dir, name) as string;
  };
  const cli = (...args: string[]) => spawnSync(node, ['bin/openflow3d.mjs', ...args], { encoding: 'utf8' });
  it('check and compare take the operations file', () => {
    const a = put('a.json', { ...site, name: 'A' });
    const b = put('b.json', { ...site, name: 'B' });
    const three = put('three.json', ops(3));
    const five = put('five.json', ops(5));
    const bad = cli('check', a, '--operations', put('bad.json', ops(3, { load: { dest: 'right' } })));
    expect(bad.status).toBe(1);
    expect(bad.stdout).toContain('T1\'s loads for "right"');
    const out = JSON.parse(cli('compare', a, b, '--operations', `${three},${five}`, '--seeds', '1-2', '--json').stdout);
    expect(out.variants[0].diffs[0]).toMatchObject({ kpi: 'Received', diff: { mean: 2 } });
    const one = cli('compare', a, b, '--operations', three);
    expect(one.stdout).toContain('one run of each (seed 1)');
    expect(cli('compare', a, b, '--operations', `${three},${five},${three}`).stderr).toMatch(/one for each \(2\), not 3/);
    rmSync(dir, { recursive: true });
  });
});
