// Read-only equipment pose state (equipmentPose): each kind follows the phases the engine
// times, reading it changes nothing, and it is the same after a timeline seek.
import { describe, expect, it } from 'vitest';
import {
  Fleet,
  LoopSorter,
  Path,
  Simulation,
  Sink,
  Source,
  StorageAisle,
  Timeline,
  TruckDock,
  Workstation,
  equipmentPose,
  vec3,
  type DockPose,
  type FleetPose,
  type SorterInduct,
  type SorterPose,
  type StoragePose,
  type VehiclePose,
  type WorkstationPose,
} from '../src/core/index.js';
import { StackerCrane } from '../src/equipment-extra/index.js';
import type { StackerPose } from '../src/core/index.js';

/** An invented site: a forklift from a pickup on the floor to a conveyor at 0.8 m, and an inbound dock. */
function site(sim: Simulation) {
  const sink = new Sink(sim, { id: 'sink' });
  const belt = sim.track({ id: 'belt', path: Path.line(vec3(11, 0.8, 0), vec3(16, 0.8, 0)) }).connect(sink);
  const fleet = new Fleet(sim, { id: 'fl', kind: 'forklift', waypoints: { pick: vec3(0, 0, 0), drop: vec3(10, 0, 0) }, lanes: [['pick', 'drop']], vehicles: 1, handlingTime: 4 });
  const pick = fleet.addPickup({ id: 'in', at: 'pick', place: [1.1, 0] });
  fleet.addDropoff({ id: 'out', at: 'drop', output: belt });
  new Source(sim, { id: 'src', output: pick, interval: 1e6, limit: 1, startAt: 1, make: () => ({ length: 1.2, width: 0.8, height: 1 }) });
  const dockSink = new Sink(sim, { id: 'dsink' });
  const dock = new TruckDock(sim, { id: 'dock', position: vec3(0, 0, 20), mode: 'inbound', interval: 1e6, firstAt: 0, capacity: 2, handlingTime: 10, maneuverTime: 20, output: dockSink });
  return { fleet, dock };
}

describe('forklift forks', () => {
  it('go to the floor at the pick, carry height on the way, the belt height at the put', () => {
    const sim = new Simulation({ seed: 1 });
    site(sim);
    const seen: VehiclePose[] = [];
    while (sim.time < 40) {
      sim.step();
      seen.push(equipmentPose(sim, 'fl/vehicle/0') as VehiclePose);
    }
    const at = (state: string, phase: string) => seen.filter((p) => p.state === state && p.forkPhase === phase);
    expect(at('loading', 'atLevel').length).toBeGreaterThan(0);
    for (const p of at('loading', 'atLevel')) expect(p.forkHeight).toBeCloseTo(0, 9);
    for (const p of at('unloading', 'atLevel')) expect(p.forkHeight).toBeCloseTo(0.8, 9);
    expect(at('unloading', 'atLevel').length).toBeGreaterThan(0);
    for (const p of seen.filter((x) => x.state === 'toDropoff')) {
      expect(p.forkHeight).toBe(0.15);
      expect(p.estimate).toBe(false);
    }
    for (const p of seen.filter((x) => x.state === 'loading' || x.state === 'unloading')) {
      expect(p.estimate).toBe(true);
      expect(p.forkHeight).toBeGreaterThanOrEqual(0);
      expect(p.forkHeight).toBeLessThanOrEqual(0.8);
    }
    // Smooth: no jump bigger than the easing allows in one 0.02 s step of a 4 s handling.
    for (let i = 1; i < seen.length; i++) expect(Math.abs(seen[i]!.forkHeight - seen[i - 1]!.forkHeight)).toBeLessThan(0.05);
    expect(seen.at(-1)!.forkHeight).toBe(0.15);
    const all = equipmentPose(sim, 'fl') as FleetPose;
    expect(all.kind).toBe('fleet');
    expect(all.vehicles[0]!.kind).toBe('forklift');
  });

  it('names unknown ids and vehicles', () => {
    const sim = new Simulation();
    site(sim);
    expect(() => equipmentPose(sim, 'nope')).toThrow(/Unknown node "nope"/);
    expect(() => equipmentPose(sim, 'fl/vehicle/3')).toThrow(/no vehicle 3/);
    expect(() => equipmentPose(sim, 'dock/vehicle/0')).toThrow(/not a fleet/);
    expect(equipmentPose(sim, 'belt')).toBeNull();
  });
});

describe('dock door and leveller', () => {
  it('open while a truck unloads, shut after it leaves', () => {
    const sim = new Simulation({ seed: 1 });
    site(sim);
    const seen: [number, DockPose][] = [];
    while (sim.time < 120) {
      sim.step();
      seen.push([sim.time, equipmentPose(sim, 'dock') as DockPose]);
    }
    const docked = seen.filter(([, p]) => p.phase === 'docked');
    expect(docked.length).toBeGreaterThan(0);
    for (const [, p] of docked) expect([p.doorOpen, p.leveller, p.truck]).toEqual([1, true, 1]);
    // Arrival 0–20 s: shut until the last 5 s.
    for (const [t, p] of seen.filter(([t, p]) => p.phase === 'arriving' && t < 14.9)) expect([t, p.doorOpen, p.leveller]).toEqual([t, 0, false]);
    const leaving = seen.filter(([, p]) => p.phase === 'leaving');
    expect(leaving.length).toBeGreaterThan(0);
    expect(leaving.at(-1)![1].doorOpen).toBe(0);
    for (const [, p] of leaving) expect(p.leveller).toBe(false);
    const after = seen.at(-1)![1];
    expect(after).toEqual({ kind: 'dock', phase: 'empty', truck: 0, doorOpen: 0, leveller: false });
    for (let i = 1; i < seen.length; i++) expect(Math.abs(seen[i]![1].doorOpen - seen[i - 1]![1].doorOpen)).toBeLessThan(0.01);
  });
});

describe('sorter trays', () => {
  it('tilt towards the chute after a discharge and come back to rest', () => {
    const sim = new Simulation({ seed: 1 });
    const path = Path.from(vec3(0, 0.8, 0)).straight(10).arc(10 / Math.PI, 180).straight(10).arc(10 / Math.PI, 180).build();
    const sorter = new LoopSorter(sim, { id: 'sorter', path, carriers: 40, speed: 2 });
    const induct = sorter.addInduct({ id: 'induct', at: 1, capacity: 3 }) as SorterInduct;
    // A chute leading off to the +z side of the first straight (heading +x, so to the right of travel).
    const sink = new Sink(sim, { id: 'out' });
    sorter.addChute({ at: 5, node: sim.track({ id: 'chute', path: Path.line(vec3(5, 0.8, 0.6), vec3(5, 0.5, 2)) }).connect(sink) });
    new Source(sim, { id: 'src', output: induct, interval: 1e6, limit: 1, make: () => ({ length: 0.6, width: 0.4, height: 0.3, dest: 'out' }) });
    let sortedAt = -1;
    const poses: [number, SorterPose][] = [];
    while (sim.time < 20) {
      sim.step();
      if (sortedAt < 0 && sim.metrics.count('sorter.sorted') > 0) sortedAt = sim.time;
      poses.push([sim.time, equipmentPose(sim, 'sorter') as SorterPose]);
    }
    expect(sortedAt).toBeGreaterThan(0);
    const peak = poses.find(([t]) => t > sortedAt + 0.3 && t < sortedAt + 0.45)![1];
    const k = peak.discharge.findIndex((d) => d !== 0);
    expect(peak.discharge[k]).toBe(1);
    expect(peak.tilt[k]).toBeCloseTo(Math.PI / 6, 12);
    expect(peak.discharge.filter((d) => d !== 0)).toHaveLength(1);
    for (const [t, p] of poses) if (t < sortedAt - 1e-9 || t > sortedAt + 1.01) expect(p.tilt.every((x) => x === 0)).toBe(true);
    expect(peak.style).toBe('tilt-tray');
  });
});

describe('load-handling devices', () => {
  it('a shuttle arm follows the load out to its slot and back from it', () => {
    const sim = new Simulation({ seed: 1 });
    const k = new Sink(sim, { id: 'k' });
    const a = new StorageAisle(sim, { id: 'a', position: vec3(0, 0, 0), levels: 1, bays: 2, depth: 2, output: k, shuttle: { handlingTime: 4 } });
    const back = sim.createLoad({}, 'x');
    a.place(back, a.slotIndex({ level: 0, side: 1, bay: 1, deep: 1 }));
    a.retrieve(back);
    const seen: StoragePose[] = [];
    while (sim.metrics.count('k.consumed') < 1 && sim.time < 600) {
      sim.step();
      seen.push(equipmentPose(sim, 'a') as StoragePose);
    }
    const h = seen.map((p) => p.shuttles[0]!.handler);
    const max = Math.max(...h.map((x) => x.extension));
    expect(max).toBeGreaterThan(0.95);
    expect(max).toBeLessThanOrEqual(1);
    expect(h.find((x) => x.extension > 0.95)!.reach).toBeGreaterThan(0); // the +z side
    expect(h.find((x) => x.extension > 0.5)!.load).toBe(back.id);
    expect(h.at(-1)!.extension).toBe(0);
    expect(seen[0]!.lifts).toHaveLength(1);
  });

  it('stacker forks reach out during a pick and are in while travelling', () => {
    const sim = new Simulation({ seed: 1 });
    const c = new StackerCrane(sim, { id: 'c', position: vec3(), bays: 10, levels: 5, handlingTime: 5 });
    c.fill(1);
    c.requestRetrieval();
    const seen: StackerPose[] = [];
    while (sim.time < 60) {
      sim.step();
      seen.push(equipmentPose(sim, 'c') as StackerPose);
    }
    const out = seen.filter((p) => p.handler.extension > 0.99);
    expect(out.length).toBeGreaterThan(0);
    expect(new Set(out.map((p) => `${p.x},${p.y}`)).size).toBeLessThanOrEqual(2); // standing still at the slot (and the P/D place)
    expect(seen.some((p) => p.handler.extension === 0 && p.handler.load === null)).toBe(true);
    expect(out[0]!.handler.estimate).toBe(true);
  });
});

describe('workstation picking cycle', () => {
  it('runs reach, grip, lift and place for each unit', () => {
    const sim = new Simulation({ seed: 1 });
    const ws = new Workstation(sim, { id: 'ws', position: vec3(0, 0, 0), operator: 'robot', pickTime: 2, sourceOutput: new Sink(sim, { id: 'so' }), orderOutput: new Sink(sim, { id: 'oo' }) });
    ws.orderPort.accept(sim.createLoad({ data: { need: { A: 3 } } }, 'x'));
    ws.sourcePort.accept(sim.createLoad({ data: { sku: 'A' } }, 'x'));
    const seen: [number, WorkstationPose][] = [];
    while (sim.time < 8) {
      sim.step();
      seen.push([sim.time, equipmentPose(sim, 'ws') as WorkstationPose]);
    }
    const at = (t: number) => seen.find(([x]) => Math.abs(x - t) < 0.011)![1];
    expect(at(0.3)).toMatchObject({ kind: 'workstation', operator: 'robot', phase: 'reach', unit: 0, units: 3 });
    expect(at(2.8).phase).toBe('grip');
    expect(at(3.1).phase).toBe('lift');
    expect(at(5.8)).toMatchObject({ phase: 'place', unit: 2 });
    expect(at(7).phase).toBe('idle');
  });
});

describe('reading poses changes nothing', () => {
  const build = (sim: Simulation) => site(sim);
  const ids = ['fl', 'fl/vehicle/0', 'dock'];

  it('gives the same run with or without reading poses every step', () => {
    const plain = new Simulation({ seed: 3 });
    build(plain);
    plain.run(150);
    const read = new Simulation({ seed: 3 });
    build(read);
    while (read.time < 150 - 1e-9) {
      read.step();
      for (const id of ids) equipmentPose(read, id);
    }
    expect(read.time).toBe(plain.time);
    expect(read.metrics.snapshot()).toEqual(plain.metrics.snapshot());
    expect(read.metrics.statNames().map((n) => [n, read.metrics.stat(n).mean])).toEqual(plain.metrics.statNames().map((n) => [n, plain.metrics.stat(n).mean]));
    expect([...read.loads].map((l) => [l.id, [...l.history]])).toEqual([...plain.loads].map((l) => [l.id, [...l.history]]));
  });

  it('is the same after a timeline seek, forwards and back', () => {
    const tl = new Timeline(build, { seed: 2 });
    const times = [3, 9, 17, 25, 33, 60, 105];
    const forward = times.map((t) => {
      tl.seek(t);
      return ids.map((id) => equipmentPose(tl.sim, id));
    });
    const back = [...times].reverse().map((t) => {
      tl.seek(t);
      return ids.map((id) => equipmentPose(tl.sim, id));
    });
    expect(back.reverse()).toEqual(forward);
  });
});
