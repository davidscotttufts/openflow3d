// Signals from equipmentPose (forks, dock doors, trays, load arms, the picking
// cycle) in openflow3d/rig: read from real runs, in a rig's units, with the
// estimates named, and agreeing with the signals that were there before.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Fleet, LoopSorter, Path, Simulation, Sink, Source, StorageAisle, TruckDock, Workstation, equipmentPose, vec3, type DockPose, type FleetPose, type SorterPose, type StoragePose, type VehiclePose, type WorkstationPose } from '../src/core/index.js';
import '../src/equipment-extra/index.js';
import { RIG_EQUIPMENT_SIGNALS, RIG_ESTIMATED_SIGNALS, type Rig, equipmentSignals, estimatedSignals, evaluateRig, poseSignals, simulationSignals } from '../src/rig/index.js';
import { assertScenario, buildScenario } from '../src/scenario/index.js';
import { advanceYielding } from './helpers/yielding.js';

const here = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));

function scenario(file: string) {
  const spec = assertScenario(JSON.parse(readFileSync(here(file), 'utf8')));
  const sim = new Simulation({ seed: spec.seed, dt: spec.dt, streams: spec.streams });
  buildScenario(sim, spec);
  return sim;
}
const nodesOf = <T,>(sim: Simulation, kind: abstract new (...args: never[]) => T): T[] => [...sim.nodes].filter((n): n is typeof n & T => n instanceof kind);

/** Run to `duration`, reading the signals and the estimated names every `step` seconds. */
async function record(sim: Simulation, duration: number, step: number, each?: (signals: Record<string, number>, estimated: Set<string>) => void) {
  const frames: { t: number; s: Record<string, number>; est: Set<string> }[] = [];
  for (let k = 1; k * step <= duration + 1e-9; k++) {
    await advanceYielding(sim, k * step);
    const s = simulationSignals(sim);
    for (const [name, v] of Object.entries(s)) if (!Number.isFinite(v)) throw new Error(`${name} = ${v} at ${sim.time}`);
    const est = new Set(estimatedSignals(sim));
    each?.(s, est);
    frames.push({ t: sim.time, s, est });
  }
  return frames;
}

/** The runs of equal values of one signal, in order: [value, frames]. */
function runs(frames: { s: Record<string, number> }[], name: string): [number, number][] {
  const out: [number, number][] = [];
  for (const f of frames) {
    const v = f.s[name]!;
    if (out.length && out[out.length - 1]![0] === v) out[out.length - 1]![1]++;
    else out.push([v, 1]);
  }
  return out;
}

/**
 * An invented site: one forklift takes a pallet from the floor to a conveyor
 * at 0.8 m, and one truck comes to an inbound dock, unloads and leaves.
 */
function site() {
  const sim = new Simulation({ seed: 1 });
  const sink = new Sink(sim, { id: 'sink' });
  const belt = sim.track({ id: 'belt', path: Path.line(vec3(11, 0.8, 0), vec3(16, 0.8, 0)) }).connect(sink);
  const fleet = new Fleet(sim, { id: 'fl', kind: 'forklift', waypoints: { pick: vec3(0, 0, 0), drop: vec3(10, 0, 0) }, lanes: [['pick', 'drop']], vehicles: 1, handlingTime: 4 });
  const pick = fleet.addPickup({ id: 'in', at: 'pick', place: [1.1, 0] });
  fleet.addDropoff({ id: 'out', at: 'drop', output: belt });
  new Source(sim, { id: 'src', output: pick, interval: 1e6, limit: 1, startAt: 1, make: () => ({ length: 1.2, width: 0.8, height: 1 }) });
  const dock = new TruckDock(sim, { id: 'dock', position: vec3(0, 0, 20), mode: 'inbound', interval: 1e6, firstAt: 0, capacity: 2, handlingTime: 10, maneuverTime: 20, output: new Sink(sim, { id: 'dsink' }) });
  return { sim, fleet, dock };
}

/** An invented forklift model's moving parts: a mast that lifts the fork carriage, and the dock's door and leveller. */
const RIG: Rig = {
  rig: 1,
  joints: [
    // The carriage rides the mast from the floor to 3 m, at the fork height the engine gives.
    { id: 'carriage', part: 'Carriage', type: 'prismatic', axis: [0, 1, 0], limits: { min: 0, max: 3 }, driver: { type: 'signal', signal: 'fl.vehicle0.fork' } },
    // A sectional door 3 m high.
    { id: 'door', part: 'Door', type: 'prismatic', axis: [0, 1, 0], limits: { min: 0, max: 3 }, driver: { type: 'signal', signal: 'dock.door', scale: 3 } },
    // The leveller's lip swings out 60° when it is deployed.
    { id: 'lip', part: 'Lip', type: 'revolute', axis: [0, 0, 1], limits: { min: 0, max: 60 }, driver: { type: 'signal', signal: 'dock.leveller', scale: 60 } },
  ],
};

describe('a forklift mast follows the fork height through a pick and a drop', () => {
  it('down to the floor for the pick, carry height on the way, up to the belt for the drop', async () => {
    const { sim, fleet } = site();
    const carry = fleet.carry.height;
    const loaded: number[] = [];
    const frames = await record(sim, 40, 0.05, (s, est) => {
      const pose = evaluateRig(RIG, { t: sim.time, signals: s });
      expect(pose.missing).toEqual([]);
      // The mast is where the engine's fork height is, in metres, at every step.
      const v = equipmentPose(sim, 'fl/vehicle/0') as VehiclePose;
      expect(pose.joints[0]!.value).toBe(v.forkHeight);
      expect(pose.joints[0]!.translation).toEqual([0, v.forkHeight, 0]);
      expect(s['fl.vehicle0.fork']).toBe(v.forkHeight);
      expect(s['fl.vehicle0.handling']).toBe(v.progress);
      // Estimated exactly while it loads or unloads, as the record says.
      expect(s['fl.vehicle0.estimate']).toBe(v.estimate ? 1 : 0);
      expect(est.has('fl.vehicle0.fork')).toBe(v.estimate);
      expect(est.has('fl.vehicle0.forkPhase')).toBe(v.estimate);
      expect(v.estimate).toBe(v.state === 'loading' || v.state === 'unloading');
      // Position, heading and the load are the engine's own: never estimates.
      for (const k of ['x', 'y', 'z', 'yaw', 'loaded', 'down', 'handling']) expect(est.has(`fl.vehicle0.${k}`)).toBe(false);
      loaded.push(s['fl.vehicle0.loaded']!);
    });
    // The fork phases, in order: still, then a pick (to level, at level, back), still while it drives, a drop, still.
    const phases = runs(frames, 'fl.vehicle0.forkPhase');
    expect(phases.map(([v]) => v)).toEqual([0, 1, 2, 3, 0, 1, 2, 3, 0]);
    // Each stroke lasts the handling time of 4 s: 40%, 20% and 40% of it (0.05 s a frame).
    for (const at of [1, 5]) {
      expect(phases[at]![1]).toBeGreaterThanOrEqual(31);
      expect(phases[at]![1]).toBeLessThanOrEqual(33);
      expect(phases[at + 1]![1]).toBeGreaterThanOrEqual(15);
      expect(phases[at + 1]![1]).toBeLessThanOrEqual(17);
      expect(phases[at + 2]![1]).toBeGreaterThanOrEqual(31);
      expect(phases[at + 2]![1]).toBeLessThanOrEqual(33);
    }
    const first = (phase: number, after = 0) => frames.findIndex((f, i) => i >= after && f.s['fl.vehicle0.forkPhase'] === phase);
    const pickAt = first(2);
    const pickEnd = first(0, pickAt);
    const dropAt = first(2, pickEnd);
    const dropEnd = first(0, dropAt);
    const fork = (i: number) => frames[i]!.s['fl.vehicle0.fork']!;
    // The pick: the pallet is on the floor, so the forks go from the carry height down to 0 and back.
    expect(fork(0)).toBe(carry);
    for (let i = pickAt; frames[i]!.s['fl.vehicle0.forkPhase'] === 2; i++) expect(fork(i)).toBeCloseTo(0, 9);
    for (let i = first(1) + 1; i < pickAt; i++) expect(fork(i)).toBeLessThanOrEqual(fork(i - 1));
    // Between the two the forks are at the carry height while it drives, loaded.
    for (let i = pickEnd; i < first(1, pickEnd); i++) {
      expect(fork(i)).toBe(carry);
      expect(frames[i]!.s['fl.vehicle0.loaded']).toBe(1);
      expect(frames[i]!.est.has('fl.vehicle0.fork')).toBe(false);
    }
    // The drop: up to the belt at 0.8 m, monotone, held, and back down to the carry height.
    for (let i = dropAt; frames[i]!.s['fl.vehicle0.forkPhase'] === 2; i++) expect(fork(i)).toBeCloseTo(0.8, 9);
    for (let i = first(1, pickEnd) + 1; i < dropAt; i++) expect(fork(i)).toBeGreaterThanOrEqual(fork(i - 1));
    for (let i = first(3, dropAt) + 1; i < dropEnd; i++) expect(fork(i)).toBeLessThanOrEqual(fork(i - 1));
    expect(fork(dropEnd)).toBe(carry);
    expect(Math.max(...frames.map((f) => f.s['fl.vehicle0.fork']!))).toBeCloseTo(0.8, 9);
    // The engine moves the load at the end of each handling: on after the pick, off after the drop.
    expect(frames[pickEnd - 1]!.s['fl.vehicle0.loaded']).toBe(0);
    expect(frames[pickEnd]!.s['fl.vehicle0.loaded']).toBe(1);
    expect(frames[dropEnd]!.s['fl.vehicle0.loaded']).toBe(0);
    // `handling` runs 0 to 1 through each.
    expect(frames[pickAt]!.s['fl.vehicle0.handling']).toBeGreaterThanOrEqual(0.4);
    expect(frames[pickEnd - 1]!.s['fl.vehicle0.handling']).toBeGreaterThan(0.95);
    expect(frames[pickEnd]!.s['fl.vehicle0.handling']).toBe(0);
  }, 60_000);

  it('the forklifts of the distribution centre: every pick and drop is a whole stroke, and the old signals still hold', async () => {
    const sim = scenario('examples/scenarios/distribution-centre.json');
    const fleet = nodesOf(sim, Fleet)[0]!;
    const before = ['x', 'y', 'z', 'yaw', 'loaded', 'down'];
    const frames = await record(sim, 900, 0.25, (s, est) => {
      const pose = equipmentPose(sim, fleet.id) as FleetPose;
      fleet.vehicles.forEach((v, i) => {
        const at = `${fleet.id}.vehicle${i}`;
        // The signals that were there before the pose signals are unchanged.
        expect([s[`${at}.x`], s[`${at}.y`], s[`${at}.z`], s[`${at}.loaded`], s[`${at}.down`]]).toEqual([v.pos.x, v.pos.y, v.pos.z, v.load ? 1 : 0, v.down ? 1 : 0]);
        expect(s[`${at}.fork`]).toBe(pose.vehicles[i]!.forkHeight);
        expect(s[`${at}.fork`]).toBeGreaterThanOrEqual(0);
        expect(s[`${at}.fork`]).toBeLessThanOrEqual(fleet.carry.height);
        expect(est.has(`${at}.fork`)).toBe(pose.vehicles[i]!.estimate);
        for (const k of before) expect(est.has(`${at}.${k}`)).toBe(false);
      });
    });
    fleet.vehicles.forEach((_, i) => {
      const phases = runs(frames, `${fleet.id}.vehicle${i}.forkPhase`).map(([v]) => v);
      // Always still, to level, at level, back, still: never out of order.
      expect(phases.length).toBeGreaterThan(8);
      for (let k = 0; k + 1 < phases.length; k++) expect([phases[k], phases[k + 1]]).toEqual([phases[k], (phases[k]! + 1) % 4]);
    });
  }, 120_000);
});

describe('a dock door through one truck visit', () => {
  it('shut, opening as the truck backs in, open with the leveller out while it unloads, shutting as it leaves', async () => {
    const { sim } = site();
    const frames = await record(sim, 80, 0.1, (s, est) => {
      const pose = evaluateRig(RIG, { t: sim.time, signals: s });
      const d = equipmentPose(sim, 'dock') as DockPose;
      expect(pose.joints[1]!.value).toBeCloseTo(3 * d.doorOpen, 12);
      expect(pose.joints[2]!.value).toBe(d.leveller ? 60 : 0);
      expect(s['dock.door']).toBe(d.doorOpen);
      // The old signals and the pose say the same thing.
      expect(s['dock.truck']).toBe(d.truck);
      expect(s['dock.docked']).toBe(d.leveller ? 1 : 0);
      expect(s['dock.docked']).toBe(s['dock.leveller']);
      expect(s['dock.docked']).toBe(s['dock.phase'] === 2 ? 1 : 0);
      // The door is an estimate; the truck, the leveller and the phase are the engine's.
      expect(s['dock.estimate']).toBe(1);
      expect(est.has('dock.door')).toBe(true);
      for (const k of ['truck', 'docked', 'leveller', 'phase', 'yard', 'loads', 'down']) expect(est.has(`dock.${k}`)).toBe(false);
    });
    // One visit: backing up (20 s), at the door (2 loads of 10 s), pulling away (20 s), gone.
    const phases = runs(frames, 'dock.phase');
    expect(phases.map(([v]) => v)).toEqual([1, 2, 3, 0]);
    expect(phases[0]![1]).toBeGreaterThanOrEqual(198);
    expect(phases[0]![1]).toBeLessThanOrEqual(200);
    expect(phases[2]![1]).toBeGreaterThanOrEqual(199);
    expect(phases[2]![1]).toBeLessThanOrEqual(201);
    const door = frames.map((f) => f.s['dock.door']!);
    const phase = frames.map((f) => f.s['dock.phase']!);
    const docked = phase.indexOf(2);
    const leaving = phase.indexOf(3);
    const gone = phase.indexOf(0);
    // Shut for the first 15 s of the 20 s manoeuvre, then opening over the last 5 s, never going back.
    for (let i = 0; i < 148; i++) expect(door[i]).toBe(0);
    for (let i = 1; i < docked; i++) expect(door[i]).toBeGreaterThanOrEqual(door[i - 1]!);
    expect(door[docked - 25]).toBeCloseTo(0.5, 1);
    expect(door[docked - 1]).toBeGreaterThan(0.99);
    // Open all the time the truck is at the door.
    for (let i = docked; i < leaving; i++) expect(door[i]).toBe(1);
    // Shutting over the first 5 s of the way out, then shut.
    for (let i = leaving + 1; i < gone; i++) expect(door[i]).toBeLessThanOrEqual(door[i - 1]!);
    expect(door[leaving + 25]).toBeCloseTo(0.5, 1);
    for (let i = leaving + 51; i < frames.length; i++) expect(door[i]).toBe(0);
    // The rig's door is between 0 and 3 m and was seen part of the way.
    expect(new Set(door.map((v) => +v.toFixed(3))).size).toBeGreaterThan(40);
  }, 60_000);

  it('the docks of the distribution centre agree with the signals that were there before', async () => {
    const sim = scenario('examples/scenarios/distribution-centre.json');
    const docks = nodesOf(sim, TruckDock);
    const frames = await record(sim, 1800, 1, (s) => {
      for (const d of docks) {
        const p = equipmentPose(sim, d.id) as DockPose;
        expect(s[`${d.id}.truck`]).toBe(p.truck);
        expect(s[`${d.id}.docked`]).toBe(s[`${d.id}.leveller`]);
        expect(s[`${d.id}.door`]).toBeGreaterThanOrEqual(0);
        expect(s[`${d.id}.door`]).toBeLessThanOrEqual(1);
        // The door is never open without a truck on its way in, at the door or on its way out.
        if (s[`${d.id}.phase`] === 0) expect(s[`${d.id}.door`]).toBe(0);
        if (s[`${d.id}.phase`] === 2) expect(s[`${d.id}.door`]).toBe(1);
      }
    });
    // Some dock saw a whole visit, with the door part of the way open on the way.
    const visited = docks.filter((d) => new Set(frames.map((f) => f.s[`${d.id}.phase`])).size === 4);
    expect(visited.length).toBeGreaterThan(0);
    for (const d of visited) expect(frames.some((f) => f.s[`${d.id}.door`]! > 0 && f.s[`${d.id}.door`]! < 1)).toBe(true);
  }, 120_000);
});

describe('sorter trays, load arms and the picking cycle', () => {
  it('a tray tilts in degrees towards its chute, and comes back', async () => {
    const sim = scenario('examples/scenarios/distribution-centre.json');
    const sorter = nodesOf(sim, LoopSorter)[0]!;
    expect(sorter.style).toBe('tilt-tray');
    let most = 0;
    const tilted = new Set<string>();
    await record(sim, 600, 0.25, (s, est) => {
      const p = equipmentPose(sim, sorter.id) as SorterPose;
      expect(s[`${sorter.id}.estimate`]).toBe(1);
      p.tilt.forEach((rad, i) => {
        const deg = s[`${sorter.id}.carrier${i}.tilt`]!;
        // Radians in the pose, degrees in a rig.
        expect(deg).toBeCloseTo((rad * 180) / Math.PI, 9);
        expect(deg).toBeCloseTo(30 * s[`${sorter.id}.carrier${i}.discharge`]!, 9);
        expect(Math.abs(deg)).toBeLessThanOrEqual(30 + 1e-9);
        expect(est.has(`${sorter.id}.carrier${i}.tilt`)).toBe(true);
        expect(est.has(`${sorter.id}.carrier${i}.discharge`)).toBe(true);
        most = Math.max(most, Math.abs(deg));
        if (deg !== 0) tilted.add(`${i}`);
      });
      // The loop's own figures are not estimates.
      for (const k of ['fill', 'travel', 'down']) expect(est.has(`${sorter.id}.${k}`)).toBe(false);
    });
    // Trays went to the full 30° (not 0.52, which would be radians), and many of them tilted.
    expect(most).toBeCloseTo(30, 6);
    expect(tilted.size).toBeGreaterThan(5);
  }, 120_000);

  it('shuttle arms reach into the rack; the old shuttle and lift signals agree with the pose', async () => {
    const sim = scenario('examples/scenarios/goods-to-person.json');
    const aisle = nodesOf(sim, StorageAisle)[0]!;
    const reached = new Set<number>();
    let handled = 0;
    const frames = await record(sim, 600, 0.25, (s, est) => {
      const p = equipmentPose(sim, aisle.id) as StoragePose;
      p.shuttles.forEach((sh) => {
        const at = `${aisle.id}.shuttle${sh.level}`;
        expect(s[`${at}.x`]).toBe(sh.x);
        expect(s[`${at}.reach`]).toBe(sh.handler.reach);
        expect(s[`${at}.extension`]).toBe(sh.handler.extension);
        expect(s[`${at}.extension`]).toBeGreaterThanOrEqual(0);
        expect(s[`${at}.extension`]).toBeLessThanOrEqual(1);
        expect(s[`${at}.handling`]).toBe(sh.handler.load === null ? 0 : 1);
        // The arms follow the load as the engine moves it: measured, and said so.
        expect(s[`${at}.estimate`]).toBe(0);
        expect(est.has(`${at}.reach`)).toBe(false);
        if (s[`${at}.handling`] === 0) expect(s[`${at}.reach`]).toBe(0);
        else handled++;
        if (Math.abs(sh.handler.reach) > 0.3) reached.add(Math.sign(sh.handler.reach));
      });
      p.lifts.forEach((l, i) => expect(s[`${aisle.id}.lift${i}.height`]).toBe(l.y));
    });
    expect(handled).toBeGreaterThan(50);
    // Into both sides of the aisle.
    expect([...reached].sort()).toEqual([-1, 1]);
    expect(frames.some((f) => [...f.est].some((n) => n.startsWith(`${aisle.id}.`)))).toBe(false);
  }, 120_000);

  it('a stacker crane\'s forks stroke out during a pick and a set-down, as an estimate', async () => {
    const sim = scenario('examples/equipment-extra/stacker-crane.json');
    const crane = [...sim.nodes].find((n) => (n as { energyKind?: string }).energyKind === 'stacker') as unknown as { id: string };
    expect(Object.keys(equipmentSignals(crane, sim.time))).toEqual(Object.keys(RIG_EQUIPMENT_SIGNALS['stacker-crane']!));
    let out = 0;
    const sides = new Set<number>();
    await record(sim, 600, 0.25, (s, est) => {
      const p = equipmentPose(sim, crane.id) as { x: number; y: number; handler: { reach: number; extension: number } };
      // The old carriage signals and the pose agree.
      expect(s[`${crane.id}.x`]).toBe(p.x);
      expect(s[`${crane.id}.height`]).toBe(p.y);
      expect(s[`${crane.id}.reach`]).toBe(p.handler.reach);
      expect(s[`${crane.id}.extension`]).toBeGreaterThanOrEqual(0);
      expect(s[`${crane.id}.extension`]).toBeLessThanOrEqual(1 + 1e-9);
      expect(s[`${crane.id}.estimate`]).toBe(1);
      expect(est.has(`${crane.id}.reach`)).toBe(true);
      expect(est.has(`${crane.id}.extension`)).toBe(true);
      expect(est.has(`${crane.id}.x`)).toBe(false);
      expect(est.has(`${crane.id}.height`)).toBe(false);
      if (s[`${crane.id}.handling`] === 0) expect(s[`${crane.id}.reach`]).toBe(0);
      if (s[`${crane.id}.reach`] !== 0) {
        out++;
        sides.add(Math.sign(s[`${crane.id}.reach`]!));
      }
    });
    expect(out).toBeGreaterThan(50);
    expect(sides.size).toBeGreaterThan(0);
  }, 120_000);

  it('a workstation\'s pick runs reach, grip, lift and place for each unit', async () => {
    const sim = new Simulation({ seed: 3 });
    const ws = new Workstation(sim, { id: 'ws', position: vec3(), operator: 'robot', pickTime: 4, orderOutput: new Sink(sim, { id: 'orders-out' }), sourceOutput: new Sink(sim, { id: 'totes-out' }) });
    new Source(sim, { id: 'orders', output: ws.orderPort, interval: 30, make: (s) => ({ data: { need: { A: 1 + Math.floor(s.rng.next() * 3) } } }) });
    new Source(sim, { id: 'totes', output: ws.sourcePort, interval: 20, make: () => ({ data: { sku: 'A', qty: 50 } }) });
    const frames = await record(sim, 600, 0.1, (s, est) => {
      const p = equipmentPose(sim, 'ws') as WorkstationPose;
      // The old flag and the pose agree: a phase exactly while a pick is under way.
      expect(s['ws.picking']).toBe(s['ws.pickPhase'] === 0 ? 0 : 1);
      expect(s['ws.pickPhase']).toBe(['idle', 'reach', 'grip', 'lift', 'place'].indexOf(p.phase));
      expect(s['ws.pickProgress']).toBe(p.progress);
      expect(s['ws.pickUnit']).toBe(p.unit);
      expect(s['ws.pickUnits']).toBe(p.units);
      expect(s['ws.pickCycle']).toBeGreaterThanOrEqual(0);
      expect(s['ws.pickCycle']).toBeLessThanOrEqual(1);
      expect(s['ws.estimate']).toBe(1);
      for (const k of ['pickPhase', 'pickProgress', 'pickCycle', 'pickUnit']) expect(est.has(`ws.${k}`)).toBe(true);
      for (const k of ['picking', 'holding', 'sources', 'orders', 'down', 'pickUnits']) expect(est.has(`ws.${k}`)).toBe(false);
    });
    // Within a unit the phases come in order, and the cycle climbs from 0 to 1 through them.
    const phases = runs(frames, 'ws.pickPhase').map(([v]) => v);
    expect(phases.filter((v) => v === 4).length).toBeGreaterThan(10);
    for (let k = 0; k + 1 < phases.length; k++) {
      const [a, b] = [phases[k]!, phases[k + 1]!];
      // reach → grip → lift → place, then the next unit's reach or idle; idle → reach.
      expect(a === 0 ? b === 1 : a === 4 ? b === 1 || b === 0 : b === a + 1, `${a} then ${b}`).toBe(true);
    }
    for (let i = 1; i < frames.length; i++) {
      const [a, b] = [frames[i - 1]!.s, frames[i]!.s];
      if (b['ws.pickPhase']! > 0 && a['ws.pickPhase']! > 0 && a['ws.pickUnit'] === b['ws.pickUnit'] && b['ws.pickPhase']! >= a['ws.pickPhase']!) expect(b['ws.pickCycle']).toBeGreaterThan(a['ws.pickCycle']!);
    }
    // 4 s a unit: the cycle moves 0.025 a frame of 0.1 s.
    const mid = frames.findIndex((f, i) => i > 0 && f.s['ws.pickPhase'] === 2 && frames[i - 1]!.s['ws.pickPhase'] === 2);
    expect(frames[mid]!.s['ws.pickCycle']! - frames[mid - 1]!.s['ws.pickCycle']!).toBeCloseTo(0.025, 6);
  }, 120_000);
});

describe('poseSignals and the estimates', () => {
  it('turns one pose record into signals and names its estimates', () => {
    const { sim } = site();
    sim.run(3); // the forklift is loading from 1 s to 5 s
    const one = poseSignals(equipmentPose(sim, 'fl/vehicle/0'));
    expect(Object.keys(one.signals)).toEqual(['fork', 'forkPhase', 'handling', 'estimate']);
    expect(one.signals.estimate).toBe(1);
    expect(one.estimated).toEqual(['fork', 'forkPhase']);
    const all = poseSignals(equipmentPose(sim, 'fl'));
    expect(all.signals['vehicle0.fork']).toBe(one.signals.fork);
    expect(all.estimated).toEqual(['vehicle0.fork', 'vehicle0.forkPhase']);
    expect(poseSignals(equipmentPose(sim, 'dock')).estimated).toEqual(['door']);
    // Equipment with no pose gives nothing.
    expect(equipmentPose(sim, 'belt')).toBeNull();
    expect(poseSignals(null)).toEqual({ signals: {}, estimated: [] });
    sim.run(8); // driving to the drop
    expect(poseSignals(equipmentPose(sim, 'fl/vehicle/0')).estimated).toEqual([]);
    expect(estimatedSignals(sim)).toEqual(['dock.door']);
  });

  it('every estimated name is a signal of its kind, with a flag signal', () => {
    for (const [kind, names] of Object.entries(RIG_ESTIMATED_SIGNALS)) {
      for (const [name, flag] of Object.entries(names)) {
        expect(Object.keys(RIG_EQUIPMENT_SIGNALS[kind]!), `${kind}.${name}`).toContain(name);
        expect(Object.keys(RIG_EQUIPMENT_SIGNALS[kind]!), `${kind}.${flag}`).toContain(flag);
      }
    }
  });

  it('reading the signals every step leaves the run as it was', async () => {
    const run = async (read: boolean) => {
      const sim = scenario('examples/scenarios/distribution-centre.json');
      for (let t = 1; t <= 600; t++) {
        await advanceYielding(sim, t);
        if (read) {
          simulationSignals(sim);
          estimatedSignals(sim);
        }
      }
      return JSON.stringify([simulationSignals(sim), sim.metrics.snapshot(), sim.time]);
    };
    const [a, b, c] = [await run(true), await run(false), await run(true)];
    expect(a).toBe(b);
    expect(a).toBe(c);
  }, 120_000);

  it('equipment that is in no simulation gives its own signals and no pose', () => {
    // A dock read through something that only looks like one is not asked for a pose.
    expect(equipmentSignals({}, 0)).toEqual({});
    expect(equipmentSignals(null, 0)).toEqual({});
  });
});
