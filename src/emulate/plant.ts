// The plant emulator: a simulation that plays the plant for a controller under
// test (virtual commissioning, docs/emulate.md). It keeps a Modbus-style I/O
// image: sensor values (the bridge map's points, plus scans and positions)
// written from the model, and actuator commands read from what the controller
// writes, which drive the equipment the map names instead of the built-in
// logic. Everything else keeps its built-in behaviour. The protocols
// (modbus-server.ts, mqtt.ts) only move values in and out of the image. No
// Node modules here.
import { Station } from '../core/equipment/station.js';
import { failures } from '../core/failures.js';
import type { FlowNode, Load } from '../core/load.js';
import type { Simulation } from '../core/simulation.js';
import { type Router, Track } from '../core/track.js';
import { type ControllerMap, type TagMapping, exitsOf, validateControllerMap } from '../live/mapping.js';
import type { EquipmentState, StationState } from '../live/messages.js';
import { type BridgeMap, type ModbusAddress, type ModbusTable, type ModbusType, type PubSubField, type WordOrder, decodeRegisters, defaultType, encodeRegisters } from '../live/node/bridge-map.js';
import { type EmulateCommandKind, validateEmulationMap } from './map.js';

/** A sensor fault, a jam or a motor fault, injected with `PlantEmulator.inject`. */
export type EmulateFault =
  /** A photo-eye or zone stuck on (sees a load) or off (sees none). */
  | { type: 'stuck'; sensor: string; on: boolean }
  /** A photo-eye or zone flickering: on and off in turn, `period` seconds each. */
  | { type: 'flicker'; sensor: string; period: number }
  /** A photo-eye or zone reporting late: what it saw `delay` seconds ago. */
  | { type: 'delay'; sensor: string; delay: number }
  /** A jam: the load at, or next to reach, `position` metres along the track sticks there (its front 5 cm past it). */
  | { type: 'jam'; node: string; position: number }
  /** A motor fault: the conveyor stops whatever it is told, and reports "faulted" with the fault code `reason` (default 1). */
  | { type: 'motor'; node: string; reason?: number };

export const EMULATE_FAULT_TYPES: readonly EmulateFault['type'][] = ['stuck', 'flicker', 'delay', 'jam', 'motor'];

/** A fault in effect. */
export interface ActiveFault {
  id: number;
  fault: EmulateFault;
  /** Plant time it began. */
  since: number;
}

/** A command value that changed (or its first value, at the start). */
export interface EmulateCommandEvent {
  /** Plant time, seconds. */
  t: number;
  name: string;
  /** "run", "start", "stopper": 1 on, 0 off (after `invert`); "speed": m/s; "divert", "output": the raw value. */
  value: number;
}

export interface PlantEmulatorOptions {
  /** The bridge map with its `emulate` section (validateEmulationMap). */
  map: BridgeMap;
  /** Tags → scenario ids and positions, for points and commands that name tags. */
  controllerMap?: ControllerMap;
  /**
   * "lockstep" (default): the plant moves only when told: `advance(steps)`, or the controller writing a
   * number of steps to the clock's step register. "realtime": `start(speed)` runs it with the wall clock.
   */
  clock?: 'lockstep' | 'realtime';
  /**
   * The scan-cycle model: seconds of plant time between I/O updates. Sensor values are latched at
   * each update and commands written in between take effect at the next. 0 (default): every step.
   */
  scan?: number;
  /** Most steps one write to the step register may ask for; more is refused. Default 6000. */
  maxSteps?: number;
  /** The plant stops at this time (s): no step is taken past it, and `onEnd` is called once. Default never. */
  until?: number;
  /** Called once when the plant reaches `until`. */
  onEnd?: (emulator: PlantEmulator) => void;
  /** The number in the clock's case register (a test case, from 1). Default 0. */
  caseNumber?: number;
  /** Called for each command value that changes. An error it throws is counted, not passed on. */
  onCommand?: (event: EmulateCommandEvent) => void;
}

/** Counts, for a status line. */
export interface PlantEmulatorStats {
  /** Steps taken. */
  steps: number;
  /** Register or coil reads, and writes accepted. */
  reads: number;
  writes: number;
  /** Requests refused with an exception code. */
  refused: number;
  /** Command values that changed. */
  commands: number;
  /** Errors thrown by onCommand or onEnd, counted. */
  callbackErrors: number;
}

const OPTION_KEYS = ['map', 'controllerMap', 'clock', 'scan', 'maxSteps', 'until', 'onEnd', 'caseNumber', 'onCommand'];
/** Codes for states when neither the point nor its tag gives any. */
const EQUIPMENT_CODES: Record<EquipmentState, number> = { stopped: 0, running: 1, blocked: 2, faulted: 3 };
const STATION_CODES: Record<StationState, number> = { idle: 0, working: 1, starved: 2, blocked: 3, faulted: 4, off: 5 };
/** Entries kept in the command log. */
const KEEP_LOG = 100_000;
const EPS = 1e-9;

interface Slot {
  unit: number;
  table: ModbusTable;
  address: number;
  type: ModbusType;
  order: WordOrder;
  width: number;
}

type SensorKind = 'state' | 'station' | 'occupancy' | 'counter' | 'scan' | 'position';

interface Sensor {
  name: string;
  kind: SensorKind;
  slot?: Slot;
  bit?: number;
  opcua?: PubSubField;
  scale: number;
  offset: number;
  invert: boolean;
  track?: Track;
  at?: number;
  zone?: number;
  target?: string;
  node?: FlowNode;
  /** state → code to write. */
  codes?: Map<string, string>;
  reason?: { slot?: Slot; opcua?: PubSubField; none: number | string };
  counter?: string;
  // scan
  scanCodes?: Map<string, number>;
  unknown?: number;
  seqSlot?: Slot;
  loadSlot?: Slot;
  seen?: WeakSet<Load>;
  seq?: number;
  lastCode?: number;
  lastLoad?: number;
  empty?: number;
  /** Occupancy now, as the model has it, and its changes (for delayed faults). */
  actual?: boolean;
  history?: [number, boolean][];
  /** The value as last latched: what the controller reads. */
  value: number | boolean | string;
  reasonValue?: number | string;
}

interface Cmd {
  name: string;
  kind: EmulateCommandKind;
  slot?: Slot;
  opcua?: PubSubField;
  invert: boolean;
  scale: number;
  offset: number;
  track?: Track;
  station?: Station;
  at?: number;
  exits?: Map<number, FlowNode>;
  value: number;
}

interface TrackCtl {
  run: Cmd | null;
  motorFault: number | null;
  router?: { before: Router | undefined };
}

const key = (unit: number, table: ModbusTable, address: number) => `${unit}|${table}|${address}`;
const isBits = (t: ModbusTable) => t === 'coil' || t === 'discrete';
const RANGES: Partial<Record<ModbusType, [number, number]>> = { uint16: [0, 0xffff], int16: [-0x8000, 0x7fff], uint32: [0, 0xffffffff], int32: [-0x80000000, 0x7fffffff] };

/**
 * A simulation that plays the plant for a controller: it serves sensor
 * values and takes actuator commands through an I/O image the protocol
 * servers expose (`ModbusEmulatorServer`, `MqttEmulatorLink`).
 *
 *   const sim = new Simulation({ seed: 1 });
 *   buildScenario(sim, scenario);
 *   const plant = new PlantEmulator(sim, { map, controllerMap });   // lockstep
 *   plant.write('coil', 0, [1]);        // what a controller's FC5 does: run "induct"
 *   plant.advance(50);                   // one second at dt 0.02
 *   plant.read('discrete', 0, 5);        // the photo-eyes
 *
 * Commands drive only what the map names (a "run" command makes that
 * conveyor's motor the controller's; a "divert" its exit choice); the rest of
 * the model keeps its built-in logic. Making one changes the simulation's
 * equipment as long as it is attached; `detach()` gives it back.
 */
export class PlantEmulator {
  readonly sim: Simulation;
  readonly clock: 'lockstep' | 'realtime';
  readonly scan: number;
  readonly caseNumber: number;
  /** Every command value change, oldest first (the first values at the start too); the newest 100000 are kept. */
  readonly commandLog: EmulateCommandEvent[] = [];
  readonly stats: PlantEmulatorStats = { steps: 0, reads: 0, writes: 0, refused: 0, commands: 0, callbackErrors: 0 };
  private readonly image = new Map<string, number>();
  /** Writable addresses: a command, or the step register. */
  private readonly writable = new Map<string, Cmd | 'step'>();
  private readonly unitSet = new Set<number>();
  private readonly cmds: Cmd[] = [];
  private readonly cmdByName = new Map<string, Cmd>();
  private readonly sensorList: Sensor[] = [];
  private readonly sensorByName = new Map<string, Sensor>();
  private readonly trackCtl = new Map<Track, TrackCtl>();
  /** Stations started by the controller: armed after a start until a load comes in. */
  private readonly stationCtl = new Map<Station, { armed: boolean; occupancy: number; wasOpen: boolean }>();
  private readonly faultList: ActiveFault[] = [];
  private nextFault = 1;
  private readonly pending = new Set<Cmd>();
  private stepSlot: Slot | null = null;
  private timeSlot: Slot | null = null;
  private caseSlot: Slot | null = null;
  private readonly clockFields: { step?: PubSubField; time?: PubSubField; case?: PubSubField } = {};
  /** Most steps one request to advance may ask for. */
  readonly maxSteps: number;
  private readonly until: number;
  private readonly onEnd?: (e: PlantEmulator) => void;
  private readonly onCommand?: (e: EmulateCommandEvent) => void;
  private attached = true;
  private endedFlag = false;
  private scanIndex = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private advancing = false;

  constructor(sim: Simulation, opts: PlantEmulatorOptions) {
    if (!sim || typeof (sim as Partial<Simulation>).step !== 'function') throw new TypeError('PlantEmulator: the first argument must be a Simulation');
    if (!opts || typeof opts !== 'object') throw new TypeError('PlantEmulator: options must be an object { map, controllerMap, ... }');
    for (const k of Object.keys(opts)) if (!OPTION_KEYS.includes(k)) throw new Error(`PlantEmulator: unknown option "${k}" (options: ${OPTION_KEYS.join(', ')})`);
    const mapProblems = validateEmulationMap(opts.map);
    if (mapProblems.length) throw new Error(`PlantEmulator: the map: ${mapProblems.length === 1 ? mapProblems[0] : `\n  ${mapProblems.join('\n  ')}`}`);
    if (opts.controllerMap !== undefined) {
      const bad = validateControllerMap(opts.controllerMap, sim);
      if (bad.length) throw new Error(`PlantEmulator: the controller mapping: ${bad.length === 1 ? bad[0] : `\n  ${bad.join('\n  ')}`}`);
    }
    if (opts.clock !== undefined && opts.clock !== 'lockstep' && opts.clock !== 'realtime') throw new Error(`PlantEmulator: clock must be "lockstep" or "realtime", got ${JSON.stringify(opts.clock)}`);
    if (opts.scan !== undefined && !(typeof opts.scan === 'number' && Number.isFinite(opts.scan) && opts.scan >= 0 && opts.scan <= 60)) throw new Error(`PlantEmulator: scan must be seconds from 0 (every step) to 60, got ${String(opts.scan)}`);
    if (opts.scan && opts.scan < sim.dt - EPS) throw new Error(`PlantEmulator: scan (${opts.scan} s) must be at least the time step (${sim.dt} s), or 0`);
    if (opts.maxSteps !== undefined && !(Number.isInteger(opts.maxSteps) && opts.maxSteps >= 1 && opts.maxSteps <= 65535)) throw new Error(`PlantEmulator: maxSteps must be a whole number from 1 to 65535, got ${String(opts.maxSteps)}`);
    if (opts.until !== undefined && !(typeof opts.until === 'number' && Number.isFinite(opts.until) && opts.until >= 0)) throw new Error(`PlantEmulator: until must be a time in seconds, 0 or more, got ${String(opts.until)}`);
    if (opts.caseNumber !== undefined && !(Number.isInteger(opts.caseNumber) && opts.caseNumber >= 0 && opts.caseNumber <= 65535)) throw new Error(`PlantEmulator: caseNumber must be a whole number from 0 to 65535, got ${String(opts.caseNumber)}`);
    for (const k of ['onEnd', 'onCommand'] as const) if (opts[k] !== undefined && typeof opts[k] !== 'function') throw new TypeError(`PlantEmulator: ${k} must be a function`);
    this.sim = sim;
    this.clock = opts.clock ?? 'lockstep';
    this.scan = opts.scan ?? 0;
    this.maxSteps = opts.maxSteps ?? 6000;
    this.until = opts.until ?? Infinity;
    this.caseNumber = opts.caseNumber ?? 0;
    this.onEnd = opts.onEnd;
    this.onCommand = opts.onCommand;
    this.scanIndex = this.scan ? Math.floor(sim.time / this.scan + EPS) : 0;
    const problems: string[] = [];
    this.resolve(opts.map, opts.controllerMap, problems);
    if (problems.length) throw new Error(`PlantEmulator: ${problems.length === 1 ? problems[0] : `\n  ${problems.join('\n  ')}`}`);
    // Take over the equipment the commands drive.
    for (const c of this.cmds) this.take(c);
    // Each step, before the conveyors move, keep the motors as the controller set them (a repair by the failures
    // module turns a conveyor back on). An opt-in stepper: a simulation with no emulator has none.
    sim.add({ step: () => this.enforce() });
    for (const s of this.sensorList) if (s.kind === 'scan') this.markScanned(s);
    // Commands start from their registers' first values (0, or a speed's own value), logged at the start.
    for (const c of this.cmds) this.applyCommand(c, this.decode(c));
    this.observe();
    this.refresh();
    this.writeClock();
  }

  // ---------------------------------------------------------------- set-up

  private resolve(map: BridgeMap, cmap: ControllerMap | undefined, problems: string[]): void {
    const sim = this.sim;
    const used = new Map<string, { what: string; bits: Set<number> | null }>();
    const claim = (w: string, a: ModbusAddress, bit?: number): Slot => {
      const table = a.table;
      const type = a.type ?? defaultType(table);
      const width = type === 'uint32' || type === 'int32' || type === 'float32' ? 2 : 1;
      const slot: Slot = { unit: a.unit ?? 1, table, address: a.address, type, order: a.order ?? 'ABCD', width };
      this.unitSet.add(slot.unit);
      for (let i = 0; i < width; i++) {
        const k = key(slot.unit, table, a.address + i);
        const had = used.get(k);
        if (had && (bit === undefined || had.bits === null || had.bits.has(bit))) problems.push(`${w}: ${table} ${a.address + i}${slot.unit !== 1 ? ` of unit ${slot.unit}` : ''} is also ${had.what}`);
        else if (had) had.bits!.add(bit!);
        else used.set(k, { what: w, bits: bit === undefined ? null : new Set([bit]) });
      }
      return slot;
    };
    const tagOf = (w: string, tag: string | undefined): TagMapping | undefined => {
      if (tag === undefined) return undefined;
      const t = cmap && Object.hasOwn(cmap.tags, tag) ? cmap.tags[tag] : undefined;
      if (!t) problems.push(`${w}: no tag "${tag}" in the controller mapping${cmap ? '' : ' (none was given: pass controllerMap, or --controller-map)'}`);
      return t;
    };
    const nodeOf = (id: string): FlowNode | undefined => {
      try {
        return sim.node(id);
      } catch {
        return undefined;
      }
    };
    const trackOf = (w: string, id: string | undefined, what: string): Track | undefined => {
      if (id === undefined) return undefined;
      const n = nodeOf(id);
      if (!(n instanceof Track)) {
        problems.push(`${w}: ${n ? `"${id}" is not a track` : `no "${id}" in the scenario`}; ${what}`);
        return undefined;
      }
      return n;
    };
    const codesOf = (w: string, states: Record<string, string> | undefined, slot: Slot | undefined): Map<string, string> | undefined => {
      if (!states) return undefined;
      const m = new Map<string, string>();
      for (const [code, state] of Object.entries(states)) {
        if (m.has(state)) continue;
        if (slot && !/^-?\d+(\.\d+)?$/.test(code)) problems.push(`${w}: the state code "${code}" is not a number, so it cannot be written to a ${slot.table}`);
        m.set(state, code);
      }
      return m;
    };

    // The bridge map's points: what the controller reads.
    map.points.forEach((p, i) => {
      // An analog value (a speed, a power) has nothing in the model to come from: the emulated plant leaves it alone.
      if ((p.kind as string) === 'analog') return;
      const label = p.tag ?? p.node ?? p.counter ?? '';
      const w = `points[${i}]${label ? ` (${label})` : ''}`;
      const tag = tagOf(w, p.tag);
      if (p.tag !== undefined && !tag) return;
      const slot = p.modbus ? claim(w, p.modbus, p.bit) : undefined;
      const s: Sensor = { name: label, kind: p.kind, slot, bit: p.bit, opcua: p.opcua, scale: p.scale ?? 1, offset: p.offset ?? 0, invert: p.invert ?? false, value: 0 };
      if (p.kind === 'counter') {
        s.counter = p.counter ?? tag?.counter;
        if (s.counter === undefined) problems.push(`${w}: a counter point needs a counter name (its tag names a node)`);
      } else {
        const id = p.node ?? tag?.node;
        if (id === undefined) {
          problems.push(`${w}: a ${p.kind} point needs a node (its tag names a counter)`);
          return;
        }
        if (p.kind === 'occupancy') {
          s.track = trackOf(w, id, 'a photo-eye or zone is on a track');
          s.at = tag?.at;
          s.zone = tag?.zone ?? 0;
          if (s.at === undefined) problems.push(`${w}: a photo-eye needs its position: give it a tag whose mapping has node and at (metres along the track)`);
          s.actual = false;
          s.history = [];
        } else {
          const err = failures(sim).check(id);
          if (err) problems.push(`${w}: ${err}`);
          s.target = id;
          s.node = nodeOf(id);
          s.codes = codesOf(w, p.states ?? tag?.states, slot);
        }
      }
      if (p.reason) s.reason = { slot: p.reason.modbus ? claim(`${w}.reason`, p.reason.modbus) : undefined, opcua: p.reason.opcua, none: p.reason.none ?? 0 };
      this.addSensor(w, s, problems);
    });

    const em = map.emulate ?? {};
    for (const [i, e] of (em.sensors ?? []).entries()) {
      const w = `emulate.sensors[${i}]${e.name ?? e.tag ?? e.node ? ` (${e.name ?? e.tag ?? e.node})` : ''}`;
      const tag = tagOf(w, e.tag);
      if (e.tag !== undefined && !tag) continue;
      const id = e.node ?? tag?.node;
      const s: Sensor = { name: e.name ?? e.tag ?? `${e.node}.${e.kind}`, kind: e.kind, slot: e.modbus ? claim(w, e.modbus) : undefined, opcua: e.opcua, scale: e.scale ?? 1, offset: e.offset ?? 0, invert: false, value: 0 };
      s.track = trackOf(w, id, `a ${e.kind} sensor is on a track`);
      if (e.kind === 'scan') {
        s.at = e.at ?? tag?.at;
        if (s.at === undefined) problems.push(`${w}: a scanner needs at (metres along the track), or a tag whose mapping has one`);
        else if (s.track && s.at > s.track.length + EPS) problems.push(`${w}.at: ${s.at} m is past the end of track "${s.track.id}" (${+s.track.length.toFixed(3)} m)`);
        s.scanCodes = new Map(Object.entries(e.codes ?? {}));
        for (const dest of s.scanCodes.keys()) if (!sim.hasId(dest)) problems.push(`${w}.codes: no "${dest}" in the scenario`);
        s.unknown = e.unknown ?? 0;
        s.seqSlot = e.seq ? claim(`${w}.seq`, e.seq) : undefined;
        s.loadSlot = e.load ? claim(`${w}.load`, e.load) : undefined;
        s.seen = new WeakSet();
        s.seq = 0;
        s.lastCode = 0;
        s.lastLoad = 0;
      } else s.empty = e.empty ?? 65535;
      this.addSensor(w, s, problems);
    }

    // Commands: what the controller writes.
    for (const [i, c] of (em.commands ?? []).entries()) {
      const name = c.name ?? `${c.tag ?? c.node}.${c.kind}`;
      const w = `emulate.commands[${i}] (${name})`;
      const tag = tagOf(w, c.tag);
      if (c.tag !== undefined && !tag) continue;
      const cmd: Cmd = { name, kind: c.kind, opcua: c.opcua, invert: c.invert ?? false, scale: c.scale ?? 1, offset: c.offset ?? 0, value: Number.NaN };
      if (c.modbus) {
        cmd.slot = claim(w, c.modbus);
        for (let k = 0; k < cmd.slot.width; k++) this.writable.set(key(cmd.slot.unit, cmd.slot.table, cmd.slot.address + k), cmd);
      }
      const id = c.node ?? tag?.node;
      if (c.kind === 'run' || c.kind === 'speed' || c.kind === 'stopper' || c.kind === 'divert') {
        cmd.track = trackOf(w, id, `a ${c.kind} command drives a conveyor`);
        const t = cmd.track;
        if (t && [...this.cmds].some((o) => o.track === t && o.kind === c.kind && (c.kind !== 'stopper' || o.at === (c.at ?? tag?.at)))) problems.push(`${w}: "${t.id}" already has a ${c.kind} command`);
        if (c.kind === 'stopper') {
          cmd.at = c.at ?? tag?.at;
          if (cmd.at === undefined) problems.push(`${w}: a stopper needs at (metres along the track), or a tag whose mapping has one`);
          else if (t && cmd.at > t.length + EPS) problems.push(`${w}.at: ${cmd.at} m is past the end of track "${t.id}" (${+t.length.toFixed(3)} m)`);
        }
        if (c.kind === 'divert' && t) {
          const exits = exitsOf(t);
          if (exits.length < 2) problems.push(`${w}: track "${t.id}" has ${exits.length} exit${exits.length === 1 ? '' : 's'}; a diverter has two or more`);
          const codes = c.exits ?? tag?.exits ?? Object.fromEntries(exits.map((e, k) => [String(k + 1), e.id]));
          cmd.exits = new Map();
          for (const [code, exitId] of Object.entries(codes)) {
            const e = exits.find((x) => x.id === exitId);
            if (!/^(0|[1-9]\d{0,4})$/.test(code)) problems.push(`${w}: the exit code "${code}" must be a whole number to be written to a register`);
            else if (!e) problems.push(`${w}: "${exitId}" is not an exit of "${t.id}" (its exits: ${exits.map((x) => x.id).join(', ') || 'none'})`);
            else cmd.exits.set(Number(code), e);
          }
        }
      } else if (c.kind === 'start') {
        const n = id === undefined ? undefined : nodeOf(id);
        if (!(n instanceof Station)) problems.push(`${w}: ${n ? `"${id}" is not a station` : `no "${id}" in the scenario`}; a start command starts a station`);
        else if (this.cmds.some((o) => o.station === n)) problems.push(`${w}: "${n.id}" already has a start command`);
        else cmd.station = n;
      }
      if (this.cmdByName.has(name) || this.sensorByName.has(name)) problems.push(`${w}: the name "${name}" is used twice`);
      this.cmds.push(cmd);
      this.cmdByName.set(name, cmd);
    }

    const clock = em.clock ?? {};
    if (clock.step?.modbus) {
      this.stepSlot = claim('emulate.clock.step', clock.step.modbus);
      if (this.clock === 'lockstep') this.writable.set(key(this.stepSlot.unit, 'holding', this.stepSlot.address), 'step');
    }
    if (clock.time?.modbus) this.timeSlot = claim('emulate.clock.time', { type: 'uint32', ...clock.time.modbus });
    if (clock.case?.modbus) this.caseSlot = claim('emulate.clock.case', clock.case.modbus);
    for (const k of ['step', 'time', 'case'] as const) if (clock[k]?.opcua) this.clockFields[k] = clock[k]!.opcua;
    if (!this.unitSet.size) this.unitSet.add(1);
  }

  private addSensor(w: string, s: Sensor, problems: string[]): void {
    if (this.sensorByName.has(s.name)) problems.push(`${w}: the name "${s.name}" is used twice (give the sensor a name)`);
    this.sensorList.push(s);
    this.sensorByName.set(s.name, s);
  }

  /** Make the equipment a command drives the controller's. */
  private take(c: Cmd): void {
    const t = c.track;
    if (t && (c.kind === 'run' || c.kind === 'divert')) {
      const ctl = this.ctlOf(t);
      if (c.kind === 'run') ctl.run = c;
      else {
        ctl.router = { before: t.router };
        const exits = c.exits!;
        t.router = () => (this.attached ? (exits.get(c.value) ?? null) : null);
      }
    }
    if (c.station) {
      this.stationCtl.set(c.station, { armed: false, occupancy: c.station.occupancy, wasOpen: c.station.open });
      c.station.open = false;
    }
  }

  private ctlOf(t: Track): TrackCtl {
    let ctl = this.trackCtl.get(t);
    if (!ctl) this.trackCtl.set(t, (ctl = { run: null, motorFault: null }));
    return ctl;
  }

  // ---------------------------------------------------------------- I/O image

  /** Unit ids served (from the map; 1 if it names none). */
  get units(): number[] {
    return [...this.unitSet].sort((a, b) => a - b);
  }

  /** Command names, in map order. */
  get commandNames(): string[] {
    return this.cmds.map((c) => c.name);
  }

  /** Sensor names (points and emulated sensors), in map order. */
  get sensorNames(): string[] {
    return this.sensorList.map((s) => s.name);
  }

  /**
   * Read `quantity` coils or discrete inputs (each 0 or 1) or registers (0 to
   * 65535) from `address`, as the controller sees them (latched). Unmapped
   * addresses read 0. Returns `{ exception }` with a Modbus exception code:
   * 11 for a unit not served, 2 for addresses past 65535, 3 for a quantity
   * outside 1 to 65536.
   */
  read(table: ModbusTable, address: number, quantity: number, unit = 1): number[] | { exception: number } {
    if (!this.unitSet.has(unit)) return this.refuse(11);
    if (!(Number.isInteger(quantity) && quantity >= 1 && quantity <= 65536)) return this.refuse(3);
    if (!(Number.isInteger(address) && address >= 0 && address + quantity <= 65536)) return this.refuse(2);
    this.stats.reads++;
    const out = new Array<number>(quantity);
    for (let i = 0; i < quantity; i++) out[i] = this.image.get(key(unit, table, address + i)) ?? 0;
    return out;
  }

  /**
   * Write coils (0 or 1 each) or holding registers (0 to 65535 each) from
   * `address`, as a controller's FC5, FC6, FC15 or FC16 does. Only command
   * addresses (and in lockstep the step register) can be written: anything
   * else is refused whole with exception 2; a value out of range, or more
   * steps than `maxSteps`, with 3; a unit not served with 11. A write to the
   * step register advances the plant that many steps before it returns.
   * Returns null when it is done.
   */
  write(table: 'coil' | 'holding', address: number, values: readonly number[], unit = 1): { exception: number } | null {
    if (!this.attached) return this.refuse(4);
    if (!this.unitSet.has(unit)) return this.refuse(11);
    if (table !== 'coil' && table !== 'holding') return this.refuse(1);
    if (!(Array.isArray(values) && values.length >= 1 && values.length <= 65536)) return this.refuse(3);
    if (!(Number.isInteger(address) && address >= 0 && address + values.length <= 65536)) return this.refuse(2);
    let steps = 0;
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (!(Number.isInteger(v) && v! >= 0 && v! <= (table === 'coil' ? 1 : 0xffff))) return this.refuse(3);
      const owner = this.writable.get(key(unit, table, address + i));
      if (!owner) return this.refuse(2);
      if (owner === 'step') {
        if (v! > this.maxSteps) return this.refuse(3);
        steps = v!;
      }
    }
    this.stats.writes++;
    const touched = new Set<Cmd>();
    for (let i = 0; i < values.length; i++) {
      const k = key(unit, table, address + i);
      const owner = this.writable.get(k)!;
      if (owner === 'step') continue;
      this.image.set(k, values[i]!);
      touched.add(owner);
    }
    for (const c of touched) {
      if (this.scan) this.pending.add(c);
      else this.applyCommand(c, this.decode(c));
    }
    if (steps > 0) this.advance(steps);
    return null;
  }

  /**
   * Set a command from a raw value, as the OPC UA PubSub link does for a
   * field the controller published: a number, or true or false. Throws for a
   * name that is not a command. In the scan-cycle model it takes effect at
   * the next I/O update.
   */
  setCommand(name: string, raw: number | boolean): void {
    const c = this.cmdByName.get(name);
    if (!c) throw new Error(`PlantEmulator.setCommand: no command "${String(name)}" (commands: ${this.commandNames.join(', ') || 'none'})`);
    const v = typeof raw === 'boolean' ? +raw : raw;
    if (!(typeof v === 'number' && Number.isFinite(v))) throw new Error(`PlantEmulator.setCommand("${name}"): the value must be a finite number or true or false, got ${String(raw)}`);
    if (!this.attached) return;
    this.stats.writes++;
    if (c.slot) this.writeSlot(c.slot, v);
    else this.opcuaRaw.set(c, v);
    if (this.scan) this.pending.add(c);
    else this.applyCommand(c, this.decode(c));
  }

  /** Raw values of commands with no Modbus address (set over OPC UA PubSub). */
  private readonly opcuaRaw = new Map<Cmd, number>();

  /** A command's value now: "run", "start", "stopper" 1 or 0; "speed" m/s; "divert", "output" the raw value. */
  command(name: string): number | undefined {
    return this.cmdByName.get(name)?.value;
  }

  /** A sensor's value as the controller last saw it: a raw number, true or false for an occupancy read over OPC UA, or a state code. */
  sensor(name: string): number | boolean | string | undefined {
    return this.sensorByName.get(name)?.value;
  }

  private refuse(code: number): { exception: number } {
    this.stats.refused++;
    return { exception: code };
  }

  private readSlot(s: Slot): number {
    if (isBits(s.table)) return this.image.get(key(s.unit, s.table, s.address)) ?? 0;
    const regs: number[] = [];
    for (let i = 0; i < s.width; i++) regs.push(this.image.get(key(s.unit, s.table, s.address + i)) ?? 0);
    return decodeRegisters(regs, s.type, s.order);
  }

  /** Write a number into a slot: rounded and kept in range for whole-number types (a counter wraps, as a PLC's does). */
  private writeSlot(s: Slot, value: number, bit?: number): void {
    if (isBits(s.table)) {
      this.image.set(key(s.unit, s.table, s.address), value ? 1 : 0);
      return;
    }
    let v = value;
    if (bit !== undefined) {
      // One bit of a whole-number value: the other bits are other points'.
      let cur = this.readSlot(s);
      if (cur < 0) cur += 2 ** (16 * s.width);
      const mask = 2 ** bit;
      const on = Math.floor(cur / mask) % 2 === 1;
      v = value ? (on ? cur : cur + mask) : on ? cur - mask : cur;
      if (s.type === 'int16' && v > 0x7fff) v -= 0x10000;
      if (s.type === 'int32' && v > 0x7fffffff) v -= 0x100000000;
    }
    const range = RANGES[s.type];
    if (range) {
      v = Number.isFinite(v) ? Math.round(v) : 0;
      if (s.type === 'uint16' || s.type === 'uint32') {
        const m = range[1] + 1;
        v = ((v % m) + m) % m;
      } else v = Math.min(range[1], Math.max(range[0], v));
    } else if (!Number.isFinite(v)) v = 0;
    encodeRegisters(v, s.type as Exclude<ModbusType, 'bit'>, s.order).forEach((r, i) => this.image.set(key(s.unit, s.table, s.address + i), r));
  }

  // ---------------------------------------------------------------- commands

  private decode(c: Cmd): number {
    const raw = c.slot ? this.readSlot(c.slot) : (this.opcuaRaw.get(c) ?? (c.kind === 'speed' && c.track ? (c.track.speed - c.offset) / c.scale : 0));
    if (c.kind === 'run' || c.kind === 'start' || c.kind === 'stopper') return (raw !== 0) !== c.invert ? 1 : 0;
    if (c.kind === 'speed') return raw * c.scale + c.offset;
    return raw;
  }

  private applyCommand(c: Cmd, value: number): void {
    const was = c.value;
    if (Object.is(was, value)) return;
    if (c.kind === 'speed' && Number.isNaN(was) && c.slot) {
      // The register starts at the conveyor's own speed.
      const raw = (c.track!.speed - c.offset) / c.scale;
      this.writeSlot(c.slot, raw);
      value = this.decode(c);
    }
    c.value = value;
    this.log(c.name, value);
    const t = c.track;
    switch (c.kind) {
      case 'run':
        if (t) this.enforceTrack(t);
        break;
      case 'speed':
        if (t) t.speed = Number.isFinite(value) ? Math.max(0, value) : 0;
        break;
      case 'stopper':
        if (t && c.at !== undefined) {
          if (value) t.hold(c.at);
          else if (!this.jamAt(t, c.at)) t.unhold(c.at);
        }
        break;
      case 'start': {
        const st = c.station;
        const ctl = st && this.stationCtl.get(st);
        if (st && ctl && value && was === 0) {
          ctl.armed = true;
          ctl.occupancy = st.occupancy;
          st.open = true;
        }
        break;
      }
      default:
        break;
    }
  }

  private log(name: string, value: number): void {
    const e: EmulateCommandEvent = { t: this.sim.time, name, value };
    this.commandLog.push(e);
    if (this.commandLog.length > KEEP_LOG) this.commandLog.splice(0, this.commandLog.length - KEEP_LOG);
    this.stats.commands++;
    if (this.onCommand)
      try {
        this.onCommand(e);
      } catch {
        this.stats.callbackErrors++;
      }
  }

  private enforceTrack(t: Track): void {
    const ctl = this.trackCtl.get(t);
    if (!ctl) return;
    const want = (ctl.run ? ctl.run.value === 1 : true) && ctl.motorFault === null && !t.down;
    if (t.running !== want) t.running = want;
  }

  /** The stepper: run before the conveyors move, each step. */
  private enforce(): void {
    if (!this.attached) return;
    for (const t of this.trackCtl.keys()) this.enforceTrack(t);
  }

  // ---------------------------------------------------------------- clock

  /** True once the plant has reached `until`. */
  get ended(): boolean {
    return this.endedFlag;
  }

  /**
   * Advance the plant `steps` steps (in lockstep, what the controller's step
   * register does), updating the sensors after each, or at each scan in the
   * scan-cycle model. Stops at `until`. Returns the steps taken.
   */
  advance(steps: number): number {
    if (!(Number.isInteger(steps) && steps >= 0)) throw new RangeError(`PlantEmulator.advance: steps must be a whole number, 0 or more, got ${String(steps)}`);
    if (!this.attached || this.advancing) return 0;
    this.advancing = true;
    const sim = this.sim;
    let n = 0;
    try {
      for (; n < steps; n++) {
        if (sim.time + sim.dt / 2 > this.until) break;
        sim.step();
        this.stats.steps++;
        this.observe();
        if (!this.scan) this.refresh();
        else {
          const idx = Math.floor(sim.time / this.scan + EPS);
          if (idx !== this.scanIndex) {
            this.scanIndex = idx;
            for (const c of this.pending) this.applyCommand(c, this.decode(c));
            this.pending.clear();
            this.refresh();
          }
        }
      }
      this.writeClock();
    } finally {
      this.advancing = false;
    }
    if (!this.endedFlag && sim.time + sim.dt / 2 > this.until) {
      this.endedFlag = true;
      this.stop();
      if (this.onEnd)
        try {
          this.onEnd(this);
        } catch {
          this.stats.callbackErrors++;
        }
    }
    return n;
  }

  /**
   * Run the plant with the wall clock, `speed` times as fast (realtime clock
   * only), until `stop()` or `until`. Up to 1000 steps are taken per tick; a
   * plant too big to keep up falls behind rather than skip steps.
   */
  start(speed = 1): void {
    if (this.clock !== 'realtime') throw new Error('PlantEmulator.start: the clock is lockstep (the controller advances it); make the emulator with clock: "realtime" to run with the wall clock');
    if (!(typeof speed === 'number' && Number.isFinite(speed) && speed > 0 && speed <= 1000)) throw new RangeError(`PlantEmulator.start: speed must be above 0 and at most 1000, got ${String(speed)}`);
    if (this.timer || !this.attached) return;
    const now = () => (globalThis.performance?.now() ?? Date.now()) / 1000;
    const wall0 = now();
    const sim0 = this.sim.time;
    const every = Math.max(5, Math.min(50, (this.sim.dt * 1000) / speed));
    this.timer = setInterval(() => {
      const target = sim0 + (now() - wall0) * speed;
      const steps = Math.min(1000, Math.max(0, Math.floor((target - this.sim.time) / this.sim.dt + 0.5)));
      if (steps) this.advance(steps);
    }, every);
    (this.timer as { unref?: () => void }).unref?.();
  }

  /** Stop the wall clock (realtime). */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** True while the wall clock runs the plant. */
  get running(): boolean {
    return this.timer !== null;
  }

  private writeClock(): void {
    if (this.timeSlot) this.writeSlot(this.timeSlot, Math.round(this.sim.time * 1000));
    if (this.caseSlot) this.writeSlot(this.caseSlot, this.caseNumber);
    if (this.stepSlot) this.writeSlot(this.stepSlot, 0);
  }

  // ---------------------------------------------------------------- sensors

  private markScanned(s: Sensor): void {
    for (const l of s.track?.loads ?? []) if (l.s >= s.at! - EPS) s.seen!.add(l);
  }

  /** After each step: scans, occupancy as the model has it (kept for delayed faults), stations taking a started load. */
  private observe(): void {
    const t = this.sim.time;
    for (const s of this.sensorList) {
      if (s.kind === 'occupancy' && s.track && s.at !== undefined) {
        const occ = occupied(s.track, s.at, s.zone ?? 0);
        if (occ !== s.actual) {
          s.actual = occ;
          s.history!.push([t, occ]);
          if (s.history!.length > 10000) s.history!.splice(0, s.history!.length - 10000);
        }
      } else if (s.kind === 'scan' && s.track && s.at !== undefined) {
        const loads = s.track.loads;
        for (let i = 0; i < loads.length; i++) {
          const l = loads[i]!;
          if (l.s < s.at - EPS) break;
          if (s.seen!.has(l)) continue;
          s.seen!.add(l);
          s.seq = (s.seq! + 1) & 0xffff;
          s.lastCode = (l.dest ? s.scanCodes!.get(l.dest) : undefined) ?? s.unknown!;
          s.lastLoad = l.id & 0xffff;
        }
      }
    }
    for (const [st, ctl] of this.stationCtl)
      if (ctl.armed && st.occupancy > ctl.occupancy) {
        ctl.armed = false;
        st.open = false;
      } else if (ctl.armed) ctl.occupancy = Math.min(ctl.occupancy, st.occupancy);
  }

  /** Latch every sensor into the image: what the controller reads until the next update. */
  private refresh(): void {
    const sim = this.sim;
    for (const s of this.sensorList) {
      let raw: number | boolean | string;
      let reason: number | string | undefined;
      switch (s.kind) {
        case 'occupancy': {
          const occ = this.faulted(s, sim.time);
          raw = occ !== s.invert;
          break;
        }
        case 'state':
        case 'station': {
          const [state, why] = s.kind === 'state' ? this.equipmentState(s) : this.stationState(s);
          const code = s.codes?.get(state);
          raw = code !== undefined ? (/^-?\d+(\.\d+)?$/.test(code) ? (Number(code) - s.offset) / s.scale : code) : s.kind === 'state' ? EQUIPMENT_CODES[state as EquipmentState] : STATION_CODES[state as StationState];
          reason = why ?? s.reason?.none;
          break;
        }
        case 'counter':
          raw = (sim.metrics.count(s.counter!) - s.offset) / s.scale;
          break;
        case 'scan':
          raw = s.lastCode!;
          if (s.seqSlot) this.writeSlot(s.seqSlot, s.seq!);
          if (s.loadSlot) this.writeSlot(s.loadSlot, s.lastLoad!);
          break;
        default: {
          const front = s.track?.loads[0];
          raw = front ? (front.s - s.offset) / s.scale : s.empty!;
        }
      }
      s.value = raw;
      s.reasonValue = reason;
      if (s.slot && typeof raw !== 'string') this.writeSlot(s.slot, typeof raw === 'boolean' ? +raw : raw, s.bit);
      if (s.reason?.slot && reason !== undefined && typeof reason === 'number') this.writeSlot(s.reason.slot, reason);
    }
  }

  private equipmentState(s: Sensor): [EquipmentState, number | undefined] {
    const n = s.node;
    if (n instanceof Track) {
      const ctl = this.trackCtl.get(n);
      if (ctl?.motorFault !== null && ctl?.motorFault !== undefined) return ['faulted', ctl.motorFault];
      if (n.down) return ['faulted', undefined];
      if (!n.running || n.speed <= 0) return ['stopped', undefined];
      return [n.blocked ? 'blocked' : 'running', undefined];
    }
    if (failures(this.sim).isDown(s.target!) || n?.down) return ['faulted', undefined];
    return ['running', undefined];
  }

  private stationState(s: Sensor): [StationState, number | undefined] {
    const n = s.node;
    if (failures(this.sim).isDown(s.target!) || n?.down) return ['faulted', undefined];
    if (n instanceof Station) {
      const t = this.sim.time;
      const busy = n.busy.busyTime(t) > n.busy.busyTime(t - 1e-6);
      if (busy) return ['working', undefined];
      if (n.occupancy > 0) return ['blocked', undefined];
      return n.open || this.stationCtl.has(n) ? ['idle', undefined] : ['off', undefined];
    }
    const occ = (n as { occupancy?: unknown } | undefined)?.occupancy;
    return [typeof occ === 'number' && occ > 0 ? 'working' : 'idle', undefined];
  }

  /** An occupancy sensor's value after any sensor fault on it. */
  private faulted(s: Sensor, t: number): boolean {
    let v = s.actual!;
    for (const f of this.faultList) {
      const x = f.fault;
      if (!('sensor' in x) || x.sensor !== s.name) continue;
      if (x.type === 'stuck') v = x.on;
      else if (x.type === 'flicker') v = Math.floor((t - f.since) / x.period + EPS) % 2 === 0;
      else {
        // What it saw `delay` seconds ago: the last change at or before then.
        const h = s.history!;
        let i = h.length - 1;
        while (i >= 0 && h[i]![0] > t - x.delay + EPS) i--;
        v = i >= 0 ? h[i]![1] : false;
      }
    }
    return v;
  }

  // ---------------------------------------------------------------- faults

  /**
   * Inject a fault now. Sensor faults (stuck, flicker, delay) name an
   * occupancy point (its tag, or node); jams and motor faults a track.
   * Returns its id, for `clear`. Throws for a fault that names nothing here.
   */
  inject(fault: EmulateFault): number {
    const f = fault as unknown as Record<string, unknown>;
    if (!f || typeof f !== 'object' || !EMULATE_FAULT_TYPES.includes(f.type as EmulateFault['type'])) throw new Error(`PlantEmulator.inject: type must be one of ${EMULATE_FAULT_TYPES.join(', ')}, got ${JSON.stringify(f?.type)}`);
    const problem = this.checkFault(fault);
    if (problem) throw new Error(`PlantEmulator.inject: ${problem}`);
    const id = this.nextFault++;
    this.faultList.push({ id, fault: { ...fault }, since: this.sim.time });
    if (fault.type === 'jam') {
      const t = this.sim.node<Track>(fault.node);
      t.hold(jamPoint(t, fault.position));
    } else if (fault.type === 'motor') {
      const t = this.sim.node<Track>(fault.node);
      this.ctlOf(t).motorFault = fault.reason ?? 1;
      this.enforceTrack(t);
    }
    return id;
  }

  /** Check a fault against this plant: null if it is fine, else what is wrong, in a sentence. */
  checkFault(fault: EmulateFault): string | null {
    const f = fault as unknown as Record<string, unknown>;
    if (!f || typeof f !== 'object') return 'a fault must be an object { type, ... }';
    const keys: Record<string, string[]> = { stuck: ['sensor', 'on'], flicker: ['sensor', 'period'], delay: ['sensor', 'delay'], jam: ['node', 'position'], motor: ['node', 'reason'] };
    const allowed = keys[f.type as string];
    if (!allowed) return `type must be one of ${EMULATE_FAULT_TYPES.join(', ')}, got ${JSON.stringify(f.type)}`;
    for (const k of Object.keys(f)) if (k !== 'type' && !allowed.includes(k)) return `a "${String(f.type)}" fault takes ${allowed.join(', ')}, not "${k.slice(0, 50)}"`;
    if ('sensor' in f || f.type === 'stuck' || f.type === 'flicker' || f.type === 'delay') {
      const s = typeof f.sensor === 'string' ? this.sensorByName.get(f.sensor) : undefined;
      if (!s) {
        const eyes = this.sensorList.filter((x) => x.kind === 'occupancy').map((x) => x.name);
        return `no photo-eye or zone "${String(f.sensor)}" (sensor faults name an occupancy point: ${eyes.join(', ') || 'there are none'})`;
      }
      if (s.kind !== 'occupancy') return `"${s.name}" is a ${s.kind} sensor; sensor faults are for photo-eyes and zones (occupancy points)`;
      if (f.type === 'stuck' && typeof f.on !== 'boolean') return 'a "stuck" fault needs on: true (sees a load) or false (sees none)';
      if (f.type === 'flicker' && !(typeof f.period === 'number' && Number.isFinite(f.period) && f.period >= this.sim.dt - EPS && f.period <= 3600)) return `a "flicker" fault needs period: seconds from the time step (${this.sim.dt}) to 3600`;
      if (f.type === 'delay' && !(typeof f.delay === 'number' && Number.isFinite(f.delay) && f.delay > 0 && f.delay <= 3600)) return 'a "delay" fault needs delay: seconds above 0, at most 3600';
      return null;
    }
    let t: unknown;
    try {
      t = typeof f.node === 'string' ? this.sim.node(f.node) : undefined;
    } catch {
      t = undefined;
    }
    if (!(t instanceof Track)) return `${t ? `"${String(f.node)}" is not a track` : `no track "${String(f.node)}"`}: jams and motor faults are on conveyors`;
    if (f.type === 'jam' && !(typeof f.position === 'number' && Number.isFinite(f.position) && f.position >= 0 && f.position <= t.length + EPS)) return `a "jam" needs position: metres from 0 to ${+t.length.toFixed(3)} along "${t.id}"`;
    if (f.type === 'motor' && f.reason !== undefined && !(Number.isInteger(f.reason) && (f.reason as number) >= 0 && (f.reason as number) <= 65535)) return 'a "motor" fault\'s reason is a fault code, a whole number from 0 to 65535';
    if (f.type === 'motor' && this.faultList.some((a) => a.fault.type === 'motor' && a.fault.node === f.node)) return `"${String(f.node)}" already has a motor fault`;
    return null;
  }

  /** Clear a fault injected with `inject`. Returns false if there is none with that id. */
  clear(id: number): boolean {
    const i = this.faultList.findIndex((f) => f.id === id);
    if (i < 0) return false;
    const [{ fault }] = this.faultList.splice(i, 1) as [ActiveFault];
    if (fault.type === 'jam') {
      const t = this.sim.node<Track>(fault.node);
      const h = jamPoint(t, fault.position);
      if (!this.jamAt(t, h) && !this.cmds.some((c) => c.kind === 'stopper' && c.track === t && c.at === h && c.value === 1)) t.unhold(h);
    } else if (fault.type === 'motor') {
      const t = this.sim.node<Track>(fault.node);
      this.ctlOf(t).motorFault = null;
      this.enforceTrack(t);
    }
    return true;
  }

  /** Faults in effect, oldest first. */
  get faults(): readonly ActiveFault[] {
    return this.faultList;
  }

  private jamAt(t: Track, h: number): boolean {
    return this.faultList.some((f) => f.fault.type === 'jam' && f.fault.node === t.id && jamPoint(t, f.fault.position) === h);
  }

  // ---------------------------------------------------------------- OPC UA PubSub

  /** The values published over OPC UA PubSub: field name → value, as last latched (sensors, their reasons, scans' seq and load, the clock). */
  publishedFields(): Record<string, number | boolean | string> {
    const out: Record<string, number | boolean | string> = {};
    const name = (f: PubSubField) => (f.field ?? f.nodeId)!;
    for (const s of this.sensorList) {
      if (!s.opcua) continue;
      const f = name(s.opcua);
      out[f] = s.kind === 'occupancy' ? s.value : typeof s.value === 'number' && s.kind !== 'position' ? Math.round(s.value * 1e6) / 1e6 : s.value;
      if (s.kind === 'scan') {
        out[`${f}.seq`] = s.seq!;
        out[`${f}.load`] = s.lastLoad!;
      }
    }
    for (const s of this.sensorList) if (s.reason?.opcua && s.reasonValue !== undefined) out[name(s.reason.opcua)] = s.reasonValue;
    if (this.clockFields.time) out[name(this.clockFields.time)] = Math.round(this.sim.time * 1000);
    if (this.clockFields.case) out[name(this.clockFields.case)] = this.caseNumber;
    return out;
  }

  /** Commands the controller publishes over OPC UA PubSub, with the field each is read from; and the step field, in lockstep. */
  subscribedFields(): { commands: { name: string; field: PubSubField }[]; step: PubSubField | null } {
    return { commands: this.cmds.filter((c) => c.opcua).map((c) => ({ name: c.name, field: c.opcua! })), step: this.clock === 'lockstep' ? (this.clockFields.step ?? null) : null };
  }

  /** Give the equipment back to the built-in logic: motors on (unless failed), routers and stations as they were, stoppers and jams lifted. */
  detach(): void {
    if (!this.attached) return;
    this.stop();
    this.attached = false;
    for (const [t, ctl] of this.trackCtl) {
      if (ctl.router) t.router = ctl.router.before;
      t.running = !t.down;
    }
    for (const c of this.cmds) if (c.kind === 'stopper' && c.track && c.at !== undefined) c.track.unhold(c.at);
    for (const f of this.faultList)
      if (f.fault.type === 'jam') {
        const t = this.sim.node<Track>(f.fault.node);
        t.unhold(jamPoint(t, f.fault.position));
      }
    for (const [st, ctl] of this.stationCtl) st.open = ctl.wasOpen;
  }

  /** True until `detach()`. */
  get attachedToSim(): boolean {
    return this.attached;
  }
}

/** Where a jam at `position` holds loads: their front 5 cm past it, so the load covers a photo-eye there. */
function jamPoint(t: Track, position: number): number {
  return Math.min(t.length, position + 0.05);
}

function occupied(t: Track, at: number, zone: number): boolean {
  const lo = at - zone / 2 - EPS;
  const hi = at + zone / 2 + EPS;
  for (const l of t.loads) if (l.s - l.length / 2 <= hi && l.s + l.length / 2 >= lo) return true;
  return false;
}

/** The codes states are written as when neither the point nor its tag maps them (`states`). */
export const EMULATE_STATE_CODES: { readonly equipment: Readonly<Record<EquipmentState, number>>; readonly station: Readonly<Record<StationState, number>> } = { equipment: EQUIPMENT_CODES, station: STATION_CODES };
