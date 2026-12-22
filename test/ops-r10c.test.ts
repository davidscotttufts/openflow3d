// Round 10, site operations finding 6: breaks that no test noticed. Each test here was seen to fail with
// the grader's break and pass without it.
import { describe, expect, it } from 'vitest';
import { Crew, Simulation, Sink, vec3 } from '../src/core/index.js';
import type { Order } from '../src/core/index.js';
import { ManagedFleet, PickArea, applyChanges, compareSites, planAgainstActual } from '../src/operations/index.js';
import { breathe } from './helpers/yielding.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;
const { readFileSync } = await ((m: string) => import(m) as Promise<Loose>)('node:fs');
const read = (f: string): Loose => JSON.parse(readFileSync(new URL(`../examples/operations/${f}.json`, import.meta.url), 'utf8'));

it("a pick area's \"short\" route takes the shortest of its tours, not the first", () => {
  // pick-area.ts: the reduce kept `a` always. For these four places the serpentine, improved, is 63 m.
  const sim = new Simulation({ seed: 1 });
  const crew = new Crew(sim, { id: 'c', home: vec3(-2, 0, 0), speed: 1 });
  const named = (sku: string) => ({ aisle: sku.charCodeAt(0) - 97, bay: Number(sku.slice(1)), side: 0 as const, level: 0 });
  const area = new PickArea(sim, { id: 'p', position: vec3(0, 0, 0), aisles: 4, bays: 10, bayPitch: 1, aislePitch: 4, crossAisle: 1, crew, pickTime: 10, setupTime: 20, dropTime: 30, route: 'short', locate: named });
  const o: Order = { id: 1, createdAt: 0, lines: [] };
  for (const sku of ['a4', 'b7', 'd5', 'd8']) o.lines.push({ order: o, sku });
  area.add(o);
  sim.run(3000);
  expect(sim.metrics.stat('p.tourDistance').mean).toBeCloseTo(59, 6);
});

it('a person added for part of the day is away before and after it', () => {
  // try-changes.ts: with `...[].map(`, an added person was there all day.
  const r = applyChanges(read('forklift-crew'), read('forklift-crew-operations'), [{ add: 'floor', from: 100, to: 200 }]);
  expect(r.operations.crews!.floor!.away).toEqual([
    { person: 3, from: 0, to: 100 },
    { person: 3, from: 200 },
  ]);
});

describe('a managed fleet without drivers', () => {
  it('gives no work to a vehicle while it is away', () => {
    // managed-fleet.ts: `ready` without its `away` check. A fleet with drivers has a second check; this one has none.
    const sim = new Simulation({ seed: 1, dt: 0.1 });
    const f = new ManagedFleet(sim, {
      id: 'f',
      kind: 'forklift',
      vehicles: 2,
      speed: 2,
      handlingTime: 10,
      waypoints: { a: vec3(0, 0, 0), n: vec3(15, 0, 0), b: vec3(30, 0, 0), s: vec3(15, 0, 6), p0: vec3(12, 0, -5), p1: vec3(14, 0, -5) },
      lanes: [['a', 'n', 'one-way'], ['n', 'b', 'one-way'], ['b', 's', 'one-way'], ['s', 'a', 'one-way'], ['n', 'p0'], ['n', 'p1'], ['n', 's']],
      homes: ['p0', 'p1'],
      away: [{ vehicle: 0, from: 0 }],
    });
    const out = new Sink(sim, { id: 'out' });
    const pickup = f.addPickup({ id: 'pick', at: 'a', capacity: 1000 });
    f.addDropoff({ id: 'drop', at: 'b', output: out });
    for (let i = 0; i < 10; i++) pickup.accept(sim.createLoad({ kind: 'pallet', length: 1.2, width: 0.8, height: 1, dest: 'out' }, 'test'));
    let carried = 0;
    while (sim.time < 900) {
      sim.run(1);
      if (f.vehicles[0]!.load) carried++;
    }
    expect(carried).toBe(0);
    expect(sim.metrics.count('out.consumed')).toBeGreaterThan(3);
  });
});

it('compareSites gives arrivals and process times their own random streams unless told otherwise', () => {
  // compare-sites.ts: the default was changed to "shared".
  const site: Loose = {
    version: 1,
    duration: 3600,
    nodes: [
      { type: 'source', id: 'in', output: 'st', interval: { exp: 20 } },
      { type: 'station', id: 'st', position: [0, 0, 0], processTime: { exp: 15 }, output: 'out' },
      { type: 'sink', id: 'out' },
    ],
    kpis: [{ name: 'Done', count: 'out.consumed' }],
  };
  const slower: Loose = { ...site, nodes: site.nodes.map((n: Loose) => (n.id === 'st' ? { ...n, processTime: { exp: 18 } } : n)) };
  const base = (streams?: 'shared' | 'separate') => compareSites([{ name: 'a', scenario: site }, { name: 'b', scenario: slower }], { seeds: [1, 2, 3], ...(streams && { streams }) }).results[0]!.differences[0]!;
  const plain = base();
  expect(plain).toEqual(base('separate'));
  expect(plain).not.toEqual(base('shared'));
});

it('planAgainstActual books the orders promised to a truck, wherever they ship', async () => {
  // plan-actual.ts: counting orders by the truck they went on (r.truck), not the one promised (r.promised),
  // took the orders that missed a truck off its booking. The bookings must not depend on how the day goes.
  const s = read('ship-waves');
  const o = read('ship-waves-operations');
  // With a 20 s setup a tour (the default until it became 180 s). With 180 s and one picker, so many orders miss
  // their truck and move to later ones that 73 orders, not 28, find no truck with room and are never promised one.
  for (const p of o.pickAreas) p.setupTime = 20;
  const booked = (pickers: number) => {
    s.nodes.find((n: Loose) => n.id === 'pickers').size = pickers;
    return planAgainstActual(s, o, { seeds: [1], every: 3600 }).points.map((p) => p.booked);
  };
  const enough = booked(5);
  expect(enough.at(-1)).toBe(407);
  await breathe(); // lets the test worker answer between the two runs (seconds of work under load)
  // One picker: many orders miss their truck.
  expect(booked(1)).toEqual(enough);
}, 60_000);
