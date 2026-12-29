// Round 10 fixes for site operations (grading/round10/ops-report.md on the branch round10-notes).
import { describe, expect, it } from 'vitest';
import { handover, maintenanceCalendar, runOperations } from '../src/operations/index.js';
import scenario from '../examples/operations/truck-yard.json' with { type: 'json' };
import yardOps from '../examples/operations/truck-yard-operations.json' with { type: 'json' };

// A door that unloads a truck and then loads it, with loads for it already staged.
const bothDoor = (staging: boolean) =>
  [
    {
      version: 1,
      seed: 1,
      duration: 9000,
      nodes: [
        { type: 'dock', id: 'd', position: [0, 0, 0], mode: 'inbound', interval: 3600, output: 'k', maneuverTime: 60, handlingTime: 10, capacity: 10 },
        { type: 'sink', id: 'k' },
        { type: 'source', id: 's', interval: 30, output: 'b' },
        { type: 'track', id: 'b', path: { start: [10, 0.5, 0], heading: 180, segments: [{ straight: 9 }] }, exits: ['d'] },
      ],
    },
    {
      operations: 1,
      docks: {
        d: {
          mode: 'both',
          ...(staging && { staging: { capacity: 20, loadTime: 12 } }),
          appointments: [
            { id: 'A', at: 1000, loads: 5, takes: 4, leaveBy: 1300 },
            { id: 'B', at: 3000, loads: 8, takes: 8, leaveBy: 3500 },
          ],
        },
      },
    },
  ] as const;

describe('a door that unloads and then loads the same truck', () => {
  // Finding 2: in the step that took off the last load, a staged load went straight on before
  // what came off was counted, so one load too few was counted as unloaded.
  it.each([true, false])('counts every load that came off (staging %s)', (staging) => {
    const [s, o] = bothDoor(staging);
    const { built, sim } = runOperations(s, o);
    expect(built.doors[0]!.visits.map((v) => [v.id, v.unloaded, v.loaded])).toEqual([
      ['A', 5, 4],
      ['B', 8, 8],
    ]);
    expect(sim.metrics.count('k.consumed')).toBe(13);
  });
});

describe('the handover', () => {
  // Finding 5: tasks came in the order they were found (door by door), so a failed door came before a
  // blocked truck at the next one, and a yard truck past its leaveBy after the orders.
  it('lists what to do first in the documented order', () => {
    const sc = {
      version: 1,
      seed: 1,
      duration: 14400,
      nodes: [
        { type: 'dock', id: 'd1', position: [0, 0, 0], mode: 'inbound', interval: 3600, output: 'k' },
        { type: 'sink', id: 'k' },
        { type: 'dock', id: 'd2', position: [0, 0, 10], mode: 'inbound', interval: 3600, output: 'slow' },
        { type: 'station', id: 'slow', position: [5, 0, 10], processTime: 3000, capacity: 1, output: 'k' },
        { type: 'dock', id: 'd3', position: [0, 0, 20], mode: 'inbound', interval: 3600, output: 'k' },
      ],
      failures: [{ target: 'd1', at: 100, duration: 9000 }],
    };
    const ops = {
      operations: 1,
      docks: { d1: { appointments: [{ id: 'A', at: 0, loads: 5, leaveBy: 8000 }] }, d2: { appointments: [{ id: 'B', at: 0, loads: 10, leaveBy: 14000 }] } },
      yards: [{ id: 'y', doors: ['d3'], appointments: [{ id: 'C', at: 0, loads: 26, leaveBy: 14000 }, { id: 'D', at: 10, loads: 5, leaveBy: 500 }] }],
    };
    const kinds = handover(sc, ops, { now: 700, seeds: [1, 2] }).tasks.map((x) => x.kind);
    const order = ['blocked', 'down', 'late', 'orders', 'at risk', 'short'];
    expect(kinds).toEqual([...kinds].sort((a, b) => order.indexOf(a) - order.indexOf(b)));
    expect(kinds.slice(0, 2)).toEqual(['blocked', 'down']);
  });
});

describe('maintenance at a yard', () => {
  // Finding 4: only trucks booked at a dock were listed; a truck booked at a yard was missed even when
  // every door it may go to was out of use.
  const out = [{ what: 'door1', at: 0, takes: 28_800 }];
  it('lists a truck whose only door is out, and not one that can go to another', () => {
    const one = structuredClone(yardOps) as typeof yardOps & { yards: { id: string; appointments: { doors?: string[] }[] }[] };
    one.yards[0]!.appointments[0]!.doors = ['door1'];
    const day = maintenanceCalendar(scenario, one, out, { days: 1, seeds: [1] }).days[0]!;
    expect(day.trucks.map((t) => [t.truck, t.door, t.yard])).toEqual([['T01', 'door1', one.yards[0]!.id]]);
    expect(day.tooFew).toBe(true);
    expect(maintenanceCalendar(scenario, yardOps, out, { days: 1, seeds: [1] }).days[0]!.trucks).toEqual([]);
  });
});
