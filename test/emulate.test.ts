// openflow3d/emulate: the plant emulator in-process (no network): the map's
// emulate section, the track hold hook, commands driving the model instead of
// its built-in logic, the sensors it serves, faults, the scan-cycle model,
// lockstep through the step register, and giving the equipment back.
import { describe, expect, it } from 'vitest';
import { Simulation, Track, buildScenario } from '../src/core/index.js';
import type { ControllerMap } from '../src/live/index.js';
import { type BridgeMap, validateBridgeMap } from '../src/live/node/index.js';
import { EMULATE_STATE_CODES, type EmulateSection, PlantEmulator, type PlantEmulatorOptions, validateEmulateSection, validateEmulationMap } from '../src/emulate/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const json = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'));
const HUB = json('examples/live/parcel-hub.json');
const TAGS: ControllerMap = json('examples/live/parcel-hub-map.json');
const PLANT: BridgeMap = json('examples/emulate/parcel-hub-plant.json');

/** The parcel hub with the example plant map, or one changed by `edit`. */
function hub(opts: Partial<PlantEmulatorOptions> = {}, edit?: (m: BridgeMap) => void) {
  const sim = new Simulation({ seed: 1 });
  buildScenario(sim, HUB);
  const map: BridgeMap = structuredClone(PLANT);
  edit?.(map);
  const plant = new PlantEmulator(sim, { map, controllerMap: TAGS, ...opts });
  return { sim, plant, map, track: (id: string) => sim.node<Track>(id) };
}
const coil = (p: PlantEmulator, a: number, v: number) => expect(p.write('coil', a, [v])).toBeNull();
const runAll = (p: PlantEmulator) => p.write('coil', 0, [1, 1, 1, 1]);
const di = (p: PlantEmulator, a: number) => (p.read('discrete', a, 1) as number[])[0];
const ir = (p: PlantEmulator, a: number, n = 1) => p.read('input', a, n) as number[];

describe('the track hold hook', () => {
  it('holds loads with their front at a point until lifted; none by default', () => {
    const sim = new Simulation({ seed: 1 });
    buildScenario(sim, HUB);
    const main = sim.node<Track>('main');
    expect(main.holds).toEqual([]);
    main.hold(4);
    main.hold(4);
    expect(main.holds).toEqual([4]);
    sim.run(60);
    const front = main.loads[0]!;
    expect(front.s + front.length / 2).toBeCloseTo(4, 6);
    expect(main.loads.length).toBeGreaterThan(1);
    expect(sim.metrics.count('ship.consumed') + sim.metrics.count('packed.consumed')).toBe(0);
    expect(main.unhold(4)).toBe(true);
    expect(main.unhold(4)).toBe(false);
    expect(main.holds).toEqual([]);
    sim.run(30);
    expect(sim.metrics.count('ship.consumed') + sim.metrics.count('packed.consumed')).toBeGreaterThan(0);
    expect(() => main.hold(11)).toThrow(/hold 11 m is not on the track/);
    expect(() => main.hold(Number.NaN)).toThrow(RangeError);
  });

  it('a load already across a hold point carries on', () => {
    const sim = new Simulation({ seed: 1 });
    buildScenario(sim, HUB);
    const induct = sim.node<Track>('induct');
    while (!(induct.loads[0] && induct.loads[0].s > 2)) sim.step();
    const l = induct.loads[0]!;
    const at = l.s;
    induct.hold(at);
    sim.run(1);
    expect(l.s).toBeCloseTo(at + 1, 6);
    // The next load stops at the hold point.
    sim.run(60);
    const next = induct.loads.find((x) => x !== l)!;
    expect(next.s + next.length / 2).toBeCloseTo(at, 6);
  });
});

describe('the emulate section of a bridge map', () => {
  it('the example map is a valid bridge map and emulation map; the live bridge accepts it as it is', () => {
    expect(validateBridgeMap(PLANT)).toEqual([]);
    expect(validateEmulationMap(PLANT)).toEqual([]);
    expect(validateBridgeMap({ ...PLANT, emulate: 3 })).toContain('emulate must be an object { commands, sensors, clock, mqtt } (see docs/emulate.md)');
    // Every existing bridge map still validates.
    for (const f of ['parcel-hub-modbus.json', 'parcel-hub-opcua.json']) expect(validateEmulationMap(json(`examples/live/${f}`))).toEqual([]);
  });

  it('names the entry and field of each problem', () => {
    const bad = (section: unknown) => validateEmulateSection(section);
    expect(bad([])).toEqual(['emulate must be an object { commands, sensors, clock, mqtt }']);
    expect(bad({ extra: 1 })).toEqual(['emulate: unknown key "extra" (it takes commands, sensors, clock, mqtt)']);
    expect(bad({ commands: [{ kind: 'spin', node: 'a', modbus: { table: 'coil', address: 0 } }] })).toEqual(['emulate.commands[0] (a).kind must be one of run, speed, divert, start, stopper, output, got "spin"']);
    expect(bad({ commands: [{ kind: 'run', node: 'a', modbus: { table: 'discrete', address: 0 } }] })).toEqual([
      'emulate.commands[0] (a).modbus.table must be one of coil, holding here, got "discrete" (a controller cannot write discrete inputs or input registers)',
    ]);
    expect(bad({ commands: [{ kind: 'speed', node: 'a', modbus: { table: 'coil', address: 0 } }] })[0]).toMatch(/modbus\.table must be one of holding here/);
    expect(bad({ commands: [{ kind: 'output', modbus: { table: 'coil', address: 0 } }] })).toEqual(['emulate.commands[0]: an "output" needs a name']);
    expect(bad({ commands: [{ kind: 'run', modbus: { table: 'coil', address: 0 } }] })).toEqual(['emulate.commands[0]: give one of node or tag (what the command drives)']);
    expect(bad({ commands: [{ kind: 'run', node: 'a' }] })).toEqual(['emulate.commands[0] (a): give modbus, opcua or both (where the controller writes it)']);
    expect(bad({ commands: [{ kind: 'run', node: 'a', at: 2, modbus: { table: 'coil', address: 0 } }] })).toEqual(['emulate.commands[0] (a): only a "stopper" takes at']);
    expect(bad({ commands: [{ kind: 'divert', node: 'a', exits: { x: 'b' }, modbus: { table: 'holding', address: 0 } }] })[0]).toMatch(/exits: the code "x" must be a whole number/);
    expect(bad({ commands: [{ kind: 'speed', node: 'a', scale: 0, modbus: { table: 'holding', address: 0 } }] })).toEqual(['emulate.commands[0] (a).scale must be a finite number, not 0']);
    expect(
      bad({
        commands: [
          { kind: 'run', node: 'a', modbus: { table: 'coil', address: 0 } },
          { kind: 'run', node: 'a', modbus: { table: 'coil', address: 1 } },
        ],
      }),
    ).toEqual(['emulate.commands[1] (a): the name "a.run" is used twice; give each command and sensor its own name']);
    expect(bad({ sensors: [{ kind: 'scan', node: 'a', modbus: { table: 'coil', address: 0 } }] })[0]).toMatch(/modbus\.table must be one of holding, input here/);
    expect(bad({ sensors: [{ kind: 'position', node: 'a', codes: {}, modbus: { table: 'input', address: 0 } }] })).toEqual(['emulate.sensors[0] (a): only a "scan" takes codes']);
    expect(bad({ clock: { step: { modbus: { table: 'input', address: 0 } } } })[0]).toMatch(/clock\.step\.modbus\.table must be one of holding here/);
    expect(bad({ mqtt: { sensorTopic: 'a/#' } })).toEqual(['emulate.mqtt.sensorTopic must be a topic to publish to (no + or # wildcards)']);
  });

  it('a plant refuses ids, positions and addresses that do not fit the model', () => {
    const make = (section: EmulateSection, points = PLANT.points) => () => hub({}, (m) => ((m.emulate = section), (m.points = points)));
    expect(make({ commands: [{ kind: 'run', node: 'nope', modbus: { table: 'coil', address: 0 } }] })).toThrow(/emulate\.commands\[0\] \(nope\.run\): no "nope" in the scenario; a run command drives a conveyor/);
    expect(make({ commands: [{ kind: 'start', node: 'main', modbus: { table: 'coil', address: 0 } }] })).toThrow(/"main" is not a station; a start command starts a station/);
    expect(make({ commands: [{ kind: 'divert', node: 'induct', modbus: { table: 'holding', address: 0 } }] })).toThrow(/track "induct" has 1 exit; a diverter has two or more/);
    expect(make({ commands: [{ kind: 'divert', node: 'main', exits: { '1': 'induct' }, modbus: { table: 'holding', address: 0 } }] })).toThrow(/"induct" is not an exit of "main" \(its exits: spur, main2\)/);
    expect(make({ commands: [{ kind: 'stopper', node: 'main', at: 12, modbus: { table: 'coil', address: 0 } }] })).toThrow(/at: 12 m is past the end of track "main" \(10 m\)/);
    expect(make({ commands: [{ kind: 'run', tag: 'NO.SUCH', modbus: { table: 'coil', address: 0 } }] })).toThrow(/no tag "NO\.SUCH" in the controller mapping/);
    // An address taken twice: a command over a sensor's coil.
    expect(make({ commands: [{ kind: 'run', node: 'main', modbus: { table: 'discrete', address: 0 } as never }] })).toThrow(/modbus\.table must be one of coil, holding here/);
    expect(make({ commands: [{ kind: 'run', node: 'main', modbus: { table: 'coil', address: 0 } }, { kind: 'run', node: 'spur', modbus: { table: 'coil', address: 0 } }] })).toThrow(
      /emulate\.commands\[1\] \(spur\.run\): coil 0 is also emulate\.commands\[0\] \(main\.run\)/,
    );
    // A photo-eye with no position.
    expect(make({}, [{ kind: 'occupancy', node: 'main', modbus: { table: 'discrete', address: 0 } }])).toThrow(/a photo-eye needs its position: give it a tag whose mapping has node and at/);
    expect(() => new PlantEmulator(new Simulation(), { map: PLANT, bogus: 1 } as never)).toThrow(/unknown option "bogus"/);
    expect(() => hub({ scan: 0.01 })).toThrow(/scan \(0\.01 s\) must be at least the time step \(0\.02 s\), or 0/);
  });
});

describe('commands drive the equipment the map names', () => {
  it('motors start stopped and run when their coil is set; the rest keeps its built-in logic', () => {
    const { sim, plant, track } = hub();
    plant.advance(500);
    // The source (built-in) keeps making loads; the induct motor is the controller's, and it is off.
    expect(track('induct').running).toBe(false);
    const parked = track('induct').loads.map((l) => l.s);
    expect(parked.length).toBeGreaterThan(0);
    expect(ir(plant, 0)[0]).toBe(0); // "stopped" in the tag's codes
    runAll(plant);
    plant.advance(1);
    expect(track('induct').running).toBe(true);
    expect(ir(plant, 0)[0]).toBe(1);
    plant.advance(1500);
    expect(track('main').loads.length + track('spur').loads.length + track('main2').loads.length).toBeGreaterThan(0);
    coil(plant, 0, 0);
    const before = track('induct').loads.map((l) => l.s);
    plant.advance(100);
    expect(track('induct').loads.map((l) => l.s)).toEqual(before);
    expect(sim.time).toBeCloseTo(42.02, 6);
    // Each change is logged with its time.
    expect(plant.commandLog.filter((e) => e.name === 'CV01.RUN').map((e) => [Math.round(e.t * 100) / 100, e.value])).toEqual([
      [0, 0],
      [10, 1],
      [40.02, 0],
    ]);
  });

  it('a failure repaired by the scenario does not start a motor the controller stopped', () => {
    const { sim, plant, track } = hub();
    runAll(plant);
    coil(plant, 1, 0);
    sim.at(1, () => {
      track('main').down = true;
      track('main').running = false;
    });
    sim.at(2, () => {
      track('main').down = false;
      track('main').running = true; // what a repair does
    });
    plant.advance(200);
    expect(track('main').running).toBe(false);
  });

  it('speed: m/s = raw × scale; the register starts at the conveyor own speed', () => {
    const { plant, track } = hub();
    expect(plant.read('holding', 1, 1)).toEqual([1000]);
    expect(plant.command('CV01.SPEED')).toBe(1);
    expect(plant.write('holding', 1, [400])).toBeNull();
    expect(track('induct').speed).toBeCloseTo(0.4, 9);
  });

  it('divert: the code picks the exit; a code with no exit holds the load at the end', () => {
    const { sim, plant, track } = hub();
    runAll(plant);
    plant.advance(1500); // divert 0: loads wait at the end of main
    expect(track('main').blocked).toBe(true);
    expect(track('spur').loads.length + track('main2').loads.length).toBe(0);
    expect(plant.write('holding', 0, [2])).toBeNull();
    plant.advance(500);
    expect(track('main2').loads.length + sim.metrics.count('ship.consumed')).toBeGreaterThan(0);
    expect(track('spur').loads.length).toBe(0);
    expect(plant.write('holding', 0, [1])).toBeNull();
    const shipped = sim.metrics.count('ship.consumed') + track('main2').loads.length;
    plant.advance(1500);
    expect(track('spur').loads.length + sim.metrics.count('packed.consumed') + (sim.node('pack') as any).occupancy).toBeGreaterThan(0);
    expect(sim.metrics.count('ship.consumed') + track('main2').loads.length).toBe(shipped);
  });

  it('stopper and station start', () => {
    const { sim, plant, track } = hub({}, (m) =>
      m.emulate!.commands!.push(
        { kind: 'stopper', name: 'STOP-SPUR', node: 'spur', at: 2, modbus: { table: 'coil', address: 20 } },
        { kind: 'start', name: 'PACK.START', node: 'pack', modbus: { table: 'coil', address: 21 } },
      ),
    );
    const pack = sim.node('pack') as any;
    expect(pack.open).toBe(false);
    runAll(plant);
    coil(plant, 20, 1);
    expect(plant.write('holding', 0, [1])).toBeNull(); // everything to the spur
    plant.advance(2500);
    const front = track('spur').loads[0]!;
    expect(front.s + front.length / 2).toBeCloseTo(2, 6);
    coil(plant, 20, 0);
    plant.advance(500);
    // At the station's end, waiting for a start.
    expect(track('spur').blocked).toBe(true);
    expect(pack.occupancy).toBe(0);
    coil(plant, 21, 1);
    plant.advance(200);
    expect(pack.occupancy).toBe(1);
    // One start, one load: holding the coil on lets no more in.
    plant.advance(1500);
    expect(sim.metrics.count('pack.processed')).toBe(1);
    expect(pack.occupancy).toBe(0);
    coil(plant, 21, 0);
    coil(plant, 21, 1);
    plant.advance(100);
    expect(pack.occupancy).toBe(1);
  });
});

describe('sensors', () => {
  it('photo-eyes, states, counters, the scanner and a position, as a controller reads them', () => {
    const { sim, plant, track } = hub();
    runAll(plant);
    expect(plant.write('holding', 0, [2])).toBeNull();
    let scans = 0;
    let eyeOn = 0;
    let seq = ir(plant, 21)[0];
    for (let i = 0; i < 3000; i++) {
      plant.advance(1);
      const induct = track('induct');
      const seen = induct.loads.some((l) => Math.abs(l.s - 7) <= l.length / 2 + 1e-9);
      expect(di(plant, 0)).toBe(seen ? 1 : 0);
      eyeOn += seen ? 1 : 0;
      const [code, s, load] = ir(plant, 20, 3);
      if (s !== seq) {
        scans++;
        seq = s;
        const l = induct.loads.find((x) => (x.id & 0xffff) === load)!;
        expect(l).toBeDefined();
        expect(code).toBe(l.dest === 'pack' ? 1 : l.dest === 'ship' ? 2 : 0);
        expect(l.s).toBeGreaterThanOrEqual(3);
      }
      const front = track('main').loads[0];
      expect(ir(plant, 30)[0]).toBe(front ? Math.round(front.s * 1000) : 65535);
    }
    expect(scans).toBeGreaterThan(3);
    expect(eyeOn).toBeGreaterThan(0);
    // A uint32 counter over two registers.
    const [hi, lo] = ir(plant, 40, 2);
    expect(hi! * 65536 + lo!).toBe(sim.metrics.count('ship.consumed'));
    expect(sim.metrics.count('ship.consumed')).toBeGreaterThan(0);
    // The clock: time in ms, uint32.
    const [th, tl] = ir(plant, 100, 2);
    expect(th! * 65536 + tl!).toBe(60000);
    expect(plant.sensor('HUB1.CV01.PE1')).toBe(di(plant, 0) === 1);
  });

  it('states use the point\'s or tag\'s codes, else EMULATE_STATE_CODES', () => {
    const { plant } = hub({}, (m) => m.points.push({ kind: 'state', node: 'main2', modbus: { table: 'input', address: 50 } }, { kind: 'station', node: 'pack', modbus: { table: 'input', address: 51 } }));
    expect(ir(plant, 50, 2)).toEqual([EMULATE_STATE_CODES.equipment.stopped, EMULATE_STATE_CODES.station.idle]);
    runAll(plant);
    plant.advance(1);
    expect(ir(plant, 50)[0]).toBe(EMULATE_STATE_CODES.equipment.running);
    expect(ir(plant, 10)[0]).toBe(10); // HUB1.PK1.STATE "10": idle
  });
});

describe('faults', () => {
  it('a jam holds a load at the photo-eye; a motor fault stops a conveyor whatever it is told', () => {
    const { plant, track } = hub();
    runAll(plant);
    expect(plant.write('holding', 0, [2])).toBeNull();
    const jam = plant.inject({ type: 'jam', node: 'main', position: 5 });
    plant.advance(2000);
    expect(di(plant, 1)).toBe(1);
    const l = track('main').loads[0]!;
    expect(l.s + l.length / 2).toBeCloseTo(5.05, 6);
    expect(track('main').running).toBe(true);
    plant.clear(jam);
    plant.advance(300);
    expect(track('main').loads[0] === l ? l.s : 10).toBeGreaterThan(5.5);
    const m = plant.inject({ type: 'motor', node: 'spur', reason: 7 });
    plant.advance(1);
    expect(track('spur').running).toBe(false);
    expect(ir(plant, 2)[0]).toBe(3); // "faulted" in the tag's codes
    expect(ir(plant, 4)[0]).toBe(7); // the reason register
    expect(() => plant.inject({ type: 'motor', node: 'spur' })).toThrow(/"spur" already has a motor fault/);
    plant.clear(m);
    plant.advance(1);
    expect(track('spur').running).toBe(true);
    expect(ir(plant, 2)[0]).toBe(1);
    expect(ir(plant, 4)[0]).toBe(0);
    expect(plant.clear(m)).toBe(false);
  });

  it('sensor faults: stuck on and off, flicker, delayed', () => {
    const { plant } = hub();
    const eye = 'HUB1.CV02.PE1';
    const id = plant.inject({ type: 'stuck', sensor: eye, on: true });
    plant.advance(1);
    expect(di(plant, 1)).toBe(1);
    plant.clear(id);
    plant.advance(1);
    expect(di(plant, 1)).toBe(0);
    const f = plant.inject({ type: 'flicker', sensor: eye, period: 0.5 });
    const seen: number[] = [];
    for (let i = 0; i < 100; i++) {
      plant.advance(5);
      seen.push(di(plant, 1)!);
    }
    // 0.1 s samples of a 0.5 s on, 0.5 s off flicker.
    expect(seen.slice(0, 20).join('')).toBe('11110000011111000001');
    plant.clear(f);
    // Delayed by 2 s: the eye on the induct conveyor changes 2 s after the model's.
    runAll(plant);
    const d = plant.inject({ type: 'delay', sensor: 'HUB1.CV01.PE1', delay: 2 });
    const truth: number[] = [];
    const late: number[] = [];
    const ref = hub().plant;
    ref.advance(plant.sim.stepCount);
    runAll(ref);
    for (let i = 0; i < 2000; i++) {
      plant.advance(1);
      ref.advance(1);
      truth.push(di(ref, 0)!);
      late.push(di(plant, 0)!);
    }
    expect(truth.some((v) => v === 1)).toBe(true);
    expect(late.slice(100)).toEqual(truth.slice(0, -100));
    plant.clear(d);
    expect(() => plant.inject({ type: 'stuck', sensor: 'HUB1.CV01.STATE', on: true })).toThrow(/"HUB1\.CV01\.STATE" is a state sensor; sensor faults are for photo-eyes and zones/);
    expect(() => plant.inject({ type: 'jam', node: 'pack', position: 1 })).toThrow(/"pack" is not a track/);
    expect(() => plant.inject({ type: 'jam', node: 'main', position: 11 })).toThrow(/a "jam" needs position: metres from 0 to 10 along "main"/);
    expect(() => plant.inject({ type: 'flicker', sensor: eye, period: 0 })).toThrow(/needs period/);
  });
});

describe('clock and scan-cycle model', () => {
  it('lockstep: a write to the step register moves the plant before it returns; too many steps are refused', () => {
    const { sim, plant } = hub({ maxSteps: 100 });
    expect(plant.write('holding', 100, [50])).toBeNull();
    expect(sim.time).toBeCloseTo(1, 9);
    expect(plant.read('holding', 100, 1)).toEqual([0]);
    expect(plant.write('holding', 100, [101])).toEqual({ exception: 3 });
    expect(sim.time).toBeCloseTo(1, 9);
    // A command and the step in one write: the command first.
    const { plant: p2, track } = hub();
    p2.write('holding', 0, [2]);
    expect(p2.write('holding', 99, [0, 10])).toEqual({ exception: 2 });
    expect(track('induct').running).toBe(false);
  });

  it('until: no step past the end; onEnd once', () => {
    let ends = 0;
    const { sim, plant } = hub({ until: 2, onEnd: () => ends++ });
    expect(plant.advance(1000)).toBe(100);
    expect(plant.advance(10)).toBe(0);
    expect(sim.time).toBeCloseTo(2, 9);
    expect(ends).toBe(1);
    expect(plant.ended).toBe(true);
  });

  it('realtime: the step register is not writable', () => {
    const { plant } = hub({ clock: 'realtime' });
    expect(plant.write('holding', 100, [5])).toEqual({ exception: 2 });
    const { plant: l } = hub();
    expect(() => l.start()).toThrow(/the clock is lockstep/);
  });

  it('scan cycle: sensors latch and commands apply only at each I/O update', () => {
    const { sim, plant, track } = hub({ scan: 0.5 });
    plant.write('coil', 0, [1, 1, 1, 1]);
    // Written, read back, but not applied until the next update.
    expect(plant.read('coil', 0, 4)).toEqual([1, 1, 1, 1]);
    expect(track('induct').running).toBe(false);
    plant.advance(24);
    expect(track('induct').running).toBe(false);
    plant.advance(1);
    expect(track('induct').running).toBe(true);
    // The photo-eye image changes only at updates (every 25 steps).
    const changes: number[] = [];
    let last = di(plant, 0);
    for (let i = 0; i < 1500; i++) {
      plant.advance(1);
      const v = di(plant, 0);
      if (v !== last) changes.push(sim.stepCount);
      last = v;
    }
    expect(changes.length).toBeGreaterThan(0);
    for (const s of changes) expect(s % 25).toBe(0);
  });

  it('detach gives the equipment back', () => {
    const { sim, plant, track } = hub({}, (m) => m.emulate!.commands!.push({ kind: 'start', name: 'PACK.START', node: 'pack', modbus: { table: 'coil', address: 21 } }));
    const router = track('main').router;
    expect(router).toBeTypeOf('function');
    plant.inject({ type: 'jam', node: 'main2', position: 3 });
    plant.detach();
    expect(track('main').router).toBeUndefined();
    expect(track('induct').running).toBe(true);
    expect(track('main2').holds).toEqual([]);
    expect((sim.node('pack') as any).open).toBe(true);
    expect(plant.write('coil', 0, [0])).toEqual({ exception: 4 });
    sim.run(120);
    expect(sim.metrics.count('ship.consumed')).toBeGreaterThan(0);
  });
});
