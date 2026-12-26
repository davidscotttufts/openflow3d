// The signals of each kind of equipment, read from small simulations: every
// one finite, inside the range docs/rig.md gives, and changing when the
// equipment works. (The vertical lift is in test/rig.test.ts.)
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { Fleet, LoopSorter, Palletizer, Simulation, Sink, Source, Station, StorageAisle, TruckDock, Workstation, vec3 } from '../src/core/index.js';
import '../src/equipment-extra/index.js';
import { RIG_EQUIPMENT_SIGNALS, type Rig, clampedJoints, equipmentSignals, evaluateRig, simulationSignals } from '../src/rig/index.js';
import { assertScenario, buildScenario } from '../src/scenario/index.js';
import { advanceYielding } from './helpers/yielding.js';

const here = (p: string) => fileURLToPath(new URL(`../${p}`, import.meta.url));

interface Seen {
  min: number;
  max: number;
  distinct: Set<number>;
}

/** Run `sim` to `duration`, reading every signal each `step` seconds. Every value must be a finite number. */
async function watch(sim: Simulation, duration: number, step: number) {
  const seen = new Map<string, Seen>();
  const frames: string[] = [];
  for (let t = step; t <= duration + 1e-9; t += step) {
    await advanceYielding(sim, t);
    const signals = simulationSignals(sim);
    for (const [name, v] of Object.entries(signals)) {
      expect(typeof v === 'number' && Number.isFinite(v), `${name} = ${v} at ${sim.time}`).toBe(true);
      const s = seen.get(name) ?? { min: Infinity, max: -Infinity, distinct: new Set<number>() };
      s.min = Math.min(s.min, v);
      s.max = Math.max(s.max, v);
      if (s.distinct.size < 1000) s.distinct.add(v);
      seen.set(name, s);
    }
    frames.push(JSON.stringify(signals));
  }
  const of = (name: string) => {
    const s = seen.get(name);
    if (!s) throw new Error(`no signal "${name}" (signals: ${[...seen.keys()].slice(0, 12).join(', ')}…)`);
    return s;
  };
  /** The names that match, like /^aisle\.lift\d+\.height$/. */
  const names = (re: RegExp) => [...seen.keys()].filter((k) => re.test(k));
  const flag = (name: string) => expect([...of(name).distinct].every((v) => v === 0 || v === 1), `${name} is 0 or 1`).toBe(true);
  const within = (name: string, lo: number, hi: number) => {
    expect(of(name).min, `${name} at least ${lo}`).toBeGreaterThanOrEqual(lo);
    expect(of(name).max, `${name} at most ${hi}`).toBeLessThanOrEqual(hi);
  };
  const whole = (name: string) => expect([...of(name).distinct].every((v) => Number.isInteger(v) && v >= 0), `${name} is a count`).toBe(true);
  const moves = (name: string, atLeast = 2) => expect(of(name).distinct.size, `${name} changes`).toBeGreaterThanOrEqual(atLeast);
  return { seen, frames, of, names, flag, within, whole, moves };
}

function scenario(file: string) {
  const spec = assertScenario(JSON.parse(readFileSync(here(file), 'utf8')));
  const sim = new Simulation({ seed: spec.seed, dt: spec.dt, streams: spec.streams });
  buildScenario(sim, spec);
  return sim;
}
const nodesOf = <T,>(sim: Simulation, kind: abstract new (...args: never[]) => T): T[] => [...sim.nodes].filter((n): n is typeof n & T => n instanceof kind);
/** The signal names a node gives, with numbers as `<i>`, to compare with the table. */
const shape = (signals: Record<string, number>) => [...new Set(Object.keys(signals).map((k) => k.replace(/\d+/, '<i>')))];

describe('signals of a storage aisle and its stations', () => {
  it('lifts and shuttles move inside the aisle; a station fills and empties', async () => {
    const sim = scenario('examples/scenarios/goods-to-person.json');
    const aisle = nodesOf(sim, StorageAisle)[0]!;
    expect(shape(equipmentSignals(aisle, sim.time))).toEqual(Object.keys(RIG_EQUIPMENT_SIGNALS['storage-aisle']!));
    const w = await watch(sim, 600, 0.5);
    const lifts = w.names(/^aisle\.lift\d+\.height$/);
    const shuttles = w.names(/^aisle\.shuttle\d+\.x$/);
    expect(lifts).toHaveLength(aisle.liftCount);
    expect(shuttles).toHaveLength(aisle.levels);
    // A lift is between the floor and the top level; a shuttle is inside the aisle's length.
    const top = aisle.levelY(aisle.levels - 1);
    const length = aisle.bayX(aisle.bays - 1) + aisle.bayPitch;
    for (const name of lifts) w.within(name, 0, top + 1e-9);
    for (const name of shuttles) w.within(name, 0, length);
    // They work: some lift travels more than a level, some shuttle more than a few bays.
    expect(Math.max(...lifts.map((n) => w.of(n).max - w.of(n).min))).toBeGreaterThan(aisle.levelHeight);
    expect(Math.max(...shuttles.map((n) => w.of(n).max - w.of(n).min))).toBeGreaterThan(3 * aisle.bayPitch);
    expect(lifts.filter((n) => w.of(n).distinct.size > 10).length).toBeGreaterThan(0);
    expect(shuttles.filter((n) => w.of(n).distinct.size > 10).length).toBeGreaterThan(0);
    for (const name of w.names(/\.down$/)) w.flag(name);
    // The stations.
    const stations = nodesOf(sim, Station);
    expect(stations.length).toBeGreaterThan(0);
    expect(shape(equipmentSignals(stations[0]!, sim.time))).toEqual(Object.keys(RIG_EQUIPMENT_SIGNALS.station!));
    for (const s of stations) {
      w.whole(`${s.id}.occupancy`);
      w.within(`${s.id}.occupancy`, 0, s.capacity);
      w.flag(`${s.id}.open`);
      w.flag(`${s.id}.down`);
    }
    expect(stations.some((s) => w.of(`${s.id}.occupancy`).distinct.size > 1)).toBe(true);
  }, 120_000);

  it('`down` turns to 1 when a lift or a station fails', async () => {
    const w = await watch(scenario('examples/scenarios/goods-to-person-failures.json'), 3600, 5);
    const downs = w.names(/\.down$/);
    for (const name of downs) w.flag(name);
    expect(downs.filter((n) => /lift\d+\.down$/.test(n)).some((n) => w.of(n).max === 1)).toBe(true);
    expect(downs.filter((n) => /^pick\d+\.down$/.test(n)).some((n) => w.of(n).max === 1)).toBe(true);
  }, 120_000);
});

describe('signals of a distribution centre', () => {
  it('docks, the sorter, palletizers and forklifts', async () => {
    const sim = scenario('examples/scenarios/distribution-centre.json');
    const docks = nodesOf(sim, TruckDock);
    const sorter = nodesOf(sim, LoopSorter)[0]!;
    const palletizers = nodesOf(sim, Palletizer);
    const fleet = nodesOf(sim, Fleet)[0]!;
    expect(shape(equipmentSignals(docks[0]!, 0))).toEqual(Object.keys(RIG_EQUIPMENT_SIGNALS.dock!));
    expect(shape(equipmentSignals(sorter, 0))).toEqual(Object.keys(RIG_EQUIPMENT_SIGNALS.sorter!));
    expect(shape(equipmentSignals(palletizers[0]!, 0))).toEqual(Object.keys(RIG_EQUIPMENT_SIGNALS.palletizer!));
    // The table gives .x for a vehicle and says ".y and .z" beside it.
    expect(shape(equipmentSignals(fleet, 0)).filter((k) => !/\.(y|z)$/.test(k))).toEqual(Object.keys(RIG_EQUIPMENT_SIGNALS.fleet!));
    const w = await watch(sim, 1800, 0.5);

    // Docks: a truck comes to the door and leaves.
    expect(docks.length).toBeGreaterThan(1);
    for (const d of docks) {
      w.within(`${d.id}.truck`, 0, 1);
      w.flag(`${d.id}.docked`);
      w.flag(`${d.id}.down`);
      w.whole(`${d.id}.yard`);
      w.whole(`${d.id}.loads`);
      w.within(`${d.id}.loads`, 0, d.capacity);
    }
    const busy = docks.filter((d) => w.of(`${d.id}.docked`).distinct.size === 2);
    expect(busy.length).toBeGreaterThan(0);
    for (const d of busy) {
      // It was seen part of the way in, not only at 0 and 1.
      expect(w.of(`${d.id}.truck`).distinct.size).toBeGreaterThan(5);
      w.moves(`${d.id}.loads`, 3);
    }

    // The sorter: the loop turns, and carriers are loaded and unloaded.
    w.within('sorter.fill', 0, 1);
    w.moves('sorter.fill', 3);
    w.within('sorter.travel', 0, sorter.length);
    expect(w.of('sorter.travel').max - w.of('sorter.travel').min).toBeGreaterThan(sorter.length * 0.9);
    w.flag('sorter.down');

    // Palletizers: a case on its way to the stack, and the stack growing.
    const building = palletizers.filter((p) => w.of(`${p.id}.stack`).max > 0);
    expect(building.length).toBeGreaterThan(0);
    for (const p of palletizers) {
      w.within(`${p.id}.placing`, 0, 1);
      w.whole(`${p.id}.stack`);
      w.within(`${p.id}.stack`, 0, p.size);
      w.flag(`${p.id}.down`);
    }
    for (const p of building) {
      w.moves(`${p.id}.placing`, 10);
      w.moves(`${p.id}.stack`, 3);
    }

    // Forklifts: they drive, turn, and carry.
    expect(fleet.vehicles.length).toBeGreaterThan(0);
    const xs = w.names(/^forklifts\.vehicle\d+\.x$/);
    expect(xs).toHaveLength(fleet.vehicles.length);
    for (let i = 0; i < fleet.vehicles.length; i++) {
      const v = `forklifts.vehicle${i}`;
      w.within(`${v}.yaw`, -360, 360);
      w.flag(`${v}.loaded`);
      w.flag(`${v}.down`);
    }
    expect(xs.some((n) => w.of(n).max - w.of(n).min > 5)).toBe(true);
    expect(w.names(/^forklifts\.vehicle\d+\.z$/).some((n) => w.of(n).max - w.of(n).min > 1)).toBe(true);
    expect(w.names(/^forklifts\.vehicle\d+\.yaw$/).some((n) => w.of(n).distinct.size > 1)).toBe(true);
    expect(w.names(/^forklifts\.vehicle\d+\.loaded$/).some((n) => w.of(n).distinct.size === 2)).toBe(true);
    // The heading is in degrees: a quarter turn is 90, not 1.57.
    expect(w.names(/^forklifts\.vehicle\d+\.yaw$/).some((n) => [...w.of(n).distinct].some((v) => Math.abs(Math.abs(v) - 90) < 1e-6))).toBe(true);
  }, 180_000);

  it('the same run gives the same signals', async () => {
    const a = await watch(scenario('examples/scenarios/distribution-centre.json'), 300, 1);
    const b = await watch(scenario('examples/scenarios/distribution-centre.json'), 300, 1);
    expect(a.frames).toEqual(b.frames);
    expect(new Set(a.frames).size).toBe(a.frames.length);
  }, 120_000);
});

describe('signals of a workstation', () => {
  /** One operator picks from product totes into order totes. */
  function build() {
    const sim = new Simulation({ seed: 3 });
    const ws = new Workstation(sim, { id: 'ws', position: vec3(), pickTime: 4, orderOutput: new Sink(sim, { id: 'orders-out' }), sourceOutput: new Sink(sim, { id: 'totes-out' }) });
    new Source(sim, { id: 'orders', output: ws.orderPort, interval: 30, make: (s) => ({ data: { need: { A: 1 + Math.floor(s.rng.next() * 3) } } }) });
    new Source(sim, { id: 'totes', output: ws.sourcePort, interval: 20, make: () => ({ data: { sku: 'A', qty: 50 } }) });
    return { sim, ws };
  }

  it('is found through its ports, and shows picks under way and loads at the ports', async () => {
    const { sim, ws } = build();
    expect(Object.keys(equipmentSignals(ws, 0))).toEqual(Object.keys(RIG_EQUIPMENT_SIGNALS.workstation!));
    // The workstation is not a node of the simulation; its two ports are. Its signals are there once, under its own id.
    expect([...sim.nodes].some((n) => n === (ws as unknown))).toBe(false);
    expect(Object.keys(simulationSignals(sim)).filter((k) => k.startsWith('ws.'))).toEqual(Object.keys(RIG_EQUIPMENT_SIGNALS.workstation!).map((k) => `ws.${k}`));
    expect(Object.keys(simulationSignals(sim)).filter((k) => k.startsWith('ws.')).slice(0, 5)).toEqual(['ws.picking', 'ws.holding', 'ws.sources', 'ws.orders', 'ws.down']);
    const w = await watch(sim, 900, 0.5);
    expect(sim.metrics.count('ws.picks')).toBeGreaterThan(20);
    w.flag('ws.picking');
    w.flag('ws.holding');
    w.flag('ws.down');
    w.whole('ws.sources');
    w.whole('ws.orders');
    w.within('ws.sources', 0, ws.sourcePort.capacity);
    w.within('ws.orders', 0, ws.orderPort.capacity);
    w.moves('ws.picking');
    w.moves('ws.sources');
    w.moves('ws.orders');
    expect(w.names(/^ws\./)).toHaveLength(Object.keys(RIG_EQUIPMENT_SIGNALS.workstation!).length);
  }, 120_000);
});

describe('signals of a stacker crane', () => {
  it('the carriage travels the aisle and climbs the rack', async () => {
    const sim = scenario('examples/equipment-extra/stacker-crane.json');
    const crane = [...sim.nodes].find((n) => (n as { energyKind?: string }).energyKind === 'stacker') as unknown as { id: string; bays: number; levels: number; bayPitch: number; levelHeight: number; bayX(b: number): number; levelY(l: number): number };
    expect(crane).toBeTruthy();
    expect(Object.keys(equipmentSignals(crane, 0))).toEqual(Object.keys(RIG_EQUIPMENT_SIGNALS['stacker-crane']!));
    const w = await watch(sim, 600, 0.5);
    const x = `${crane.id}.x`;
    const y = `${crane.id}.height`;
    w.within(x, Math.min(0, crane.bayX(0)) - 1e-9, crane.bayX(crane.bays - 1) + 1e-9);
    w.within(y, 0, crane.levelY(crane.levels - 1) + 1e-9);
    expect(w.of(x).max - w.of(x).min).toBeGreaterThan(5 * crane.bayPitch);
    expect(w.of(y).max - w.of(y).min).toBeGreaterThan(2 * crane.levelHeight);
    w.moves(x, 50);
    w.moves(y, 50);
    w.flag(`${crane.id}.down`);
  }, 120_000);
});

describe('signals into a rig', () => {
  it('a dock door opens as the truck comes in, and a turntable follows a forklift\'s heading', async () => {
    // Invented parts: a door that lifts 3 m as the truck arrives, and a lamp that turns with the sorter's fill.
    const rig: Rig = {
      rig: 1,
      joints: [
        { id: 'door', part: 'Door', type: 'prismatic', axis: [0, 1, 0], limits: { min: 0, max: 3 }, driver: { type: 'signal', signal: 'in-dock.truck', scale: 3 } },
        { id: 'lamp', part: 'Lamp', type: 'revolute', axis: [0, 1, 0], limits: { min: 0, max: 90 }, driver: { type: 'signal', signal: 'sorter.fill', scale: 900 } },
        { id: 'fork', part: 'Fork', type: 'continuous', axis: [0, 1, 0], driver: { type: 'signal', signal: 'forklifts.vehicle0.yaw' } },
      ],
    };
    const sim = scenario('examples/scenarios/distribution-centre.json');
    const doors = new Set<number>();
    for (let t = 1; t <= 1800; t += 1) {
      await advanceYielding(sim, t);
      const signals = simulationSignals(sim);
      const pose = evaluateRig(rig, { t: sim.time, signals });
      expect(pose.missing).toEqual([]);
      const door = pose.joints[0]!;
      expect(door.value).toBe(Math.min(3, Math.max(0, signals['in-dock.truck']! * 3)));
      expect(door.translation[1]).toBe(door.value);
      expect(pose.joints[2]!.value).toBe(signals['forklifts.vehicle0.yaw']);
      doors.add(door.value);
      // The door's signal stays in 0 to 1, so the door is never stopped at a limit.
      expect(clampedJoints(pose).map((j) => j.id)).not.toContain('door');
    }
    expect(doors.has(0)).toBe(true);
    expect(doors.has(3)).toBe(true);
    expect(doors.size).toBeGreaterThan(5);
  }, 120_000);
});
