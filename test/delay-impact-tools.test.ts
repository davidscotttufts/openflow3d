// `openflow3d delay-impact` and the delay_impact MCP tool. Both run the built library (`npm run build`).
import { afterEach, describe, expect, it } from 'vitest';
import { distFresh } from './helpers/dist.js';
import { runNode } from './helpers/spawn.js';
import { breathe } from './helpers/yielding.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const mod = (m: string): Promise<Loose> => import(/* @vite-ignore */ m);
const built = distFresh();
const { handlers: h, checkArguments } = built ? await mod(new URL('../bin/mcp-tools.mjs', import.meta.url).pathname) : { handlers: {} as Loose, checkArguments: null as Loose };
afterEach(breathe);

const path = (f: string) => new URL(`../${f}`, import.meta.url).pathname;
const site = path('examples/operations/forklift-dock.json');
const ops = path('examples/operations/forklift-dock-operations.json');
const cli = async (...args: string[]) => {
  const r = await runNode([path('bin/openflow3d.mjs'), ...args], { timeout: 110_000 });
  return { code: r.code ?? -1, out: r.out, err: r.err };
};

/** A at the only door 15 min late makes B leave late (as in delay-impact.test.ts). */
const scenario: Loose = { version: 1, duration: 7200, nodes: [{ type: 'dock', id: 'd', position: [0, 0, 0], mode: 'inbound', interval: 3600, capacity: 24, handlingTime: 60, output: 'out' }, { type: 'sink', id: 'out' }] };
const operations: Loose = { operations: 1, docks: { d: { appointments: [{ id: 'A', at: 600, loads: 10, leaveBy: 2400 }, { id: 'B', at: 1800, loads: 10, leaveBy: 2700 }] } } };

describe.skipIf(!built)('openflow3d delay-impact', () => {
  it('prints the summary, the doors, the schedule and the fix; --json gives it all', async () => {
    const args = ['delay-impact', site, '--operations', ops, '--truck', 'R06', '--delay', '45m', '--seeds', '1-2', '--no-fixes'];
    const r = await cli(...args);
    expect([r.code, r.err]).toEqual([0, '']);
    expect(r.out).toMatch(/^2 pairs of runs with the same luck, as it is and with R06 late[^\n]+\n\nR06 comes 45 min later than it would have; it stays booked for 1:28, to leave by 2:13\.\n/);
    expect(r.out).toMatch(/\nDoors\n +Truck at it \(min\) +With the delay +Difference +R06 there\n +door-1 /);
    expect(r.out).toMatch(/\nNext loading schedule\n[^\n]+\n +R06 \(late\) +2:13 /);
    expect(r.out).toMatch(/\nWork waits for \(mean seconds a task\)\n[^]+forklifts/);
    const j = JSON.parse((await cli(...args, '--json')).out);
    expect(j).toMatchObject({ truck: 'R06', change: { truck: 'R06', delay: 2700 }, seeds: [1, 2], duration: 14400, fixes: [], tried: [] });
    expect(j.delayed.arrived.diff.mean).toBeCloseTo(2700, 6);
    // --arrives takes a clock time.
    const at = JSON.parse((await cli('delay-impact', site, '--operations', ops, '--truck', 'R06', '--arrives', '2:15', '--seeds', '1-2', '--no-fixes', '--json')).out);
    expect(at.change).toEqual({ truck: 'R06', arrives: 8100 });
    expect(at.delayed.arrived.after.mean).toBeCloseTo(8100, 6);
  }, 220_000);

  it('says what is missing or wrong', async () => {
    const base = ['delay-impact', site, '--operations', ops];
    expect((await cli(...base, '--delay', '30m')).err).toMatch(/give --truck, the booked truck that is late/);
    expect((await cli(...base, '--truck', 'R06')).err).toMatch(/give --delay \(such as 30m, 1h or 1800 seconds\) or --arrives \(such as 7:30\), one of them/);
    expect((await cli(...base, '--truck', 'R06', '--delay', '30m', '--arrives', '2:00')).err).toMatch(/one of them/);
    expect((await cli(...base, '--truck', 'R06', '--delay', 'half an hour')).err).toMatch(/--delay must be seconds or a time such as 30m or 1h, not "half an hour"/);
    expect((await cli(...base, '--truck', 'R06', '--arrives', 'noon')).err).toMatch(/--arrives must be a time such as 7:30, or seconds, not "noon"/);
    // A truck that comes early is not called late; one run is "1 run".
    const early = await cli(...base, '--truck', 'R05', '--arrives', '0:10', '--seeds', '1-2', '--no-fixes');
    expect(early.out).toMatch(/^2 pairs of runs with the same luck, as it is and with R05 coming at 0:10 \(early: booked 1:14\);/);
    expect(early.out).not.toMatch(/\b1 runs\b/);
    const nope = await cli(...base, '--truck', 'R99', '--delay', '30m', '--seeds', '1-2');
    expect(nope.code).not.toBe(0);
    expect(nope.err).toMatch(/no booked truck is called "R99"/);
    expect((await cli('delay-impact', site, '--truck', 'R06', '--delay', '30m')).err).toMatch(/give --operations/);
    expect((await cli(...base, '--truck', 'R06', '--delay', '30m', '--changes', 'x.json')).err).toMatch(/--changes does not apply to delay-impact/);
  }, 220_000);
});

describe.skipIf(!built)('delay_impact', () => {
  it('reports the impact and the fix, with provenance, the same each time', async () => {
    const r = await h.delay_impact({ scenario, operations, truck: 'A', delay: 900, seeds: [1, 2] });
    expect(r.summary[0]).toBe('A comes 15 min later than it would have; it stays booked for 0:10, to leave by 0:40.');
    expect(r).toMatchObject({ truck: 'A', change: { truck: 'A', delay: 900 }, seeds: [1, 2], duration: 7200, pushed: ['B'], fix: { change: { truck: 'B', at: 900 }, back: true } });
    expect(r.chain).toEqual([{ truck: 'B', by: 'A', door: 'd', runs: 2, later: expect.closeTo(420, -1) }]);
    expect(r.departures[0]).toMatchObject({ truck: 'B', pushed: 2, late: { before: { share: 0 }, after: { share: 1 } } });
    expect(r.note).toMatch(/simulated runs/);
    expect(r.provenance).toMatchObject({ tool: 'delay_impact', scenarioHash: expect.stringMatching(/^[0-9a-f]{8}$/), operationsHash: expect.stringMatching(/^[0-9a-f]{8}$/), seeds: [1, 2], duration: 7200, streams: 'separate' });
    const { provenance: _a, ...a } = r;
    const { provenance: _b, ...b } = await h.delay_impact({ scenario, operations, truck: 'A', delay: 900, seeds: [1, 2] });
    expect(b).toEqual(a);
    // Lists are cut at `top`, and say how many more there are.
    const cut = await h.delay_impact({ scenario, operations, truck: 'A', arrives: 1500, seeds: [1, 2], fixes: false, top: 0 });
    expect([cut.departures, cut.departuresMore, cut.fixes, cut.tried]).toEqual([[], 1, [], 0]);
  });

  it('takes the files by path', async () => {
    const r = await h.delay_impact({ path: 'examples/operations/forklift-dock.json', operationsPath: 'examples/operations/forklift-dock-operations.json', truck: 'R06', delay: 2700, seeds: [1, 2], fixes: false, duration: 9000 });
    expect(r.delayed.late.after.share).toBe(1);
    expect(r.teams.map((t: Loose) => t.team)).toEqual(['floor', 'forklifts']);
    expect(r.provenance.operationsHash).toMatch(/^[0-9a-f]{8}$/);
  }, 60_000);

  it('checks its arguments like the other tools', async () => {
    const bad = (a: Loose) => () => checkArguments('delay_impact', { scenario, operations, truck: 'A', ...a });
    expect(bad({})).toThrow(/Give `delay` \(seconds later than it would have come\) or `arrives` \(when it comes\), one of them\./);
    expect(bad({ delay: 60, arrives: 60 })).toThrow(/one of them/);
    expect(bad({ delay: -60 })).toThrow(/delay: must be 0 or more, got -60/);
    expect(bad({ delay: 1e9 })).toThrow(/delay: 1000000000 s is over this server's limit/);
    expect(bad({ delay: 60, seeds: [1] })).toThrow(/seeds: give at least 2/);
    expect(bad({ delay: 60, seeds: [1, 1] })).toThrow(/seed 1 is listed twice/);
    expect(bad({ delay: 60, seeds: Array.from({ length: 101 }, (_, i) => i) })).toThrow(/seeds: 101 seeds is over this server's limit of 100/);
    expect(bad({ delay: 60, duration: 0 })).toThrow(/duration: must be greater than 0/);
    // Round 12, delay finding 5: each crew and fleet adds to the search for a fix. 12 crews and 100 seeds:
    // 200 runs, 24 + 24 tried, and the best of 18 kinds on each seed.
    const crews = { ...scenario, nodes: [...scenario.nodes, ...Array.from({ length: 12 }, (_, i) => ({ type: 'crew', id: `c${i}`, count: 1 }))] };
    const many = { delay: 60, seeds: Array.from({ length: 100 }, (_, i) => i) };
    expect(() => checkArguments('delay_impact', { scenario: crews, operations, truck: 'A', ...many })).toThrow(/seeds: 100 seeds take up to 2048 runs, over this server's limit of 2000/);
    expect(() => checkArguments('delay_impact', { scenario: crews, operations, truck: 'A', ...many, fixes: false })).not.toThrow();
    expect(() => checkArguments('delay_impact', { scenario, operations, truck: 'A', ...many })).not.toThrow();
    expect(bad({ delay: 60, fixes: 'no' })).toThrow(/fixes: expected a boolean/);
    expect(() => checkArguments('delay_impact', { scenario, truck: 'A', delay: 60 })).toThrow(/Give `operations` or `operationsPath`: the booked trucks are in it\./);
    expect(() => checkArguments('delay_impact', { scenario, operations, delay: 60 })).toThrow(/truck: required/);
    await expect(h.delay_impact({ scenario, operations, truck: 'Z', delay: 60, seeds: [1, 2] })).rejects.toThrow(/no booked truck is called "Z"/);
  });
});
