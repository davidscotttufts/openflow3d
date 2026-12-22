// The emulation part of a bridge map: the same file that tells the live
// bridge where a controller keeps each sensor value (`points`) gains an
// optional `emulate` section for the other direction, the actuator commands a
// controller writes (motor run, speed, divert, station start, stopper) plus a
// few sensors only an emulated plant can give (barcode scans, positions) and
// the clock registers of lockstep runs (schema/bridge-map-v1.json,
// docs/emulate.md). The live bridge ignores the section. No Node modules here.
import { BRIDGE_LIMITS, MODBUS_TABLES, MODBUS_TYPES, type ModbusAddress, type ModbusTable, type ModbusType, type PubSubField, WORD_ORDERS, type WordOrder, validateBridgeMap } from '../live/node/bridge-map.js';
import { CONTROLLER_LIMITS } from '../live/messages.js';

/**
 * What a command does to the plant:
 * - "run": a conveyor motor runs (1) or stops (0);
 * - "speed": a conveyor's speed, m/s = raw × scale + offset;
 * - "divert": which exit a diverter sends the next load to, by code (`exits`); a code with no exit holds the load;
 * - "start": a station takes its next load on a rising edge (0 → 1);
 * - "stopper": a stopper at `at` metres along a conveyor is up (1, holds loads) or down (0);
 * - "output": any other controller output (an alarm coil, a beacon): recorded, not acted on.
 */
export type EmulateCommandKind = 'run' | 'speed' | 'divert' | 'start' | 'stopper' | 'output';
export const EMULATE_COMMAND_KINDS: readonly EmulateCommandKind[] = ['run', 'speed', 'divert', 'start', 'stopper', 'output'];

/** What the controller writes, and which equipment it drives instead of the built-in logic. */
export interface EmulateCommand {
  kind: EmulateCommandKind;
  /** The name test cases and reports use. Default `<tag or node>.<kind>`; needed for an "output". */
  name?: string;
  /** The scenario id it drives (a track; a station for "start") ... */
  node?: string;
  /** ... or a tag in the controller mapping that names it. Give one, except for an "output". */
  tag?: string;
  /** "stopper": metres from the track's start where the stopper is. Default the tag's `at`. */
  at?: number;
  /** Where the controller writes it over Modbus TCP: a coil or a holding register. */
  modbus?: ModbusAddress;
  /** Where the controller publishes it over OPC UA PubSub JSON (MQTT). Give modbus, opcua or both. */
  opcua?: PubSubField;
  /** "run", "start", "stopper": 0 means on. Default false. */
  invert?: boolean;
  /** "speed": m/s = raw × scale + offset. Default 1 and 0. */
  scale?: number;
  offset?: number;
  /** "divert": codes → exit ids. Default the tag's `exits`, else "1" the first exit, "2" the second and so on. */
  exits?: Record<string, string>;
}

/**
 * A sensor only an emulated plant can give, on top of the bridge map's points:
 * - "scan": a barcode scanner at a point on a track: the destination code of the last load to pass, with a count of scans and the load's id;
 * - "position": how far along a track (m) its front load is: raw = (metres − offset) / scale.
 */
export type EmulateSensorKind = 'scan' | 'position';
export const EMULATE_SENSOR_KINDS: readonly EmulateSensorKind[] = ['scan', 'position'];

export interface EmulateSensor {
  kind: EmulateSensorKind;
  /** The name faults and reports use. Default the tag, else `<node>.<kind>`. */
  name?: string;
  node?: string;
  tag?: string;
  /** "scan": metres from the track's start. Default the tag's `at`. */
  at?: number;
  /** The value: "scan" the destination code, "position" the front load's distance. */
  modbus?: ModbusAddress;
  opcua?: PubSubField;
  /** "scan": destination ids → codes (0 to 65535). A destination not listed gets `unknown`. */
  codes?: Record<string, number>;
  /** "scan": the code for a load with no destination or one not in `codes`. Default 0. */
  unknown?: number;
  /** "scan": a register counting the scans (it wraps at 65536), so each new scan is seen. */
  seq?: ModbusAddress;
  /** "scan": a register with the load's id (its low 16 bits). */
  load?: ModbusAddress;
  /** "position": raw = (metres − offset) / scale. Default 1 and 0. */
  scale?: number;
  offset?: number;
  /** "position": the raw value while the track is empty. Default 65535. */
  empty?: number;
}

/** A clock value, over Modbus, OPC UA PubSub or both. */
export interface EmulateIo {
  modbus?: ModbusAddress;
  opcua?: PubSubField;
}

/**
 * The clock. In lockstep the controller advances the plant by writing a
 * number of steps to `step` (a holding register, or a PubSub field); the
 * write is answered once the plant has moved. `time` gives the plant's time
 * in milliseconds (a uint32 unless the address says otherwise) and `case`
 * the number of the test case running (from 1; 0 outside a test run).
 */
export interface EmulateClock {
  step?: EmulateIo;
  time?: EmulateIo;
  case?: EmulateIo;
}

/** Topics for OPC UA PubSub JSON over MQTT. */
export interface EmulateMqtt {
  /** Where sensor values are published as NetworkMessages. Default "openflow3d/emulate/sensors". */
  sensorTopic?: string;
  /** Where the controller's commands are read from (wildcards allowed). Default "openflow3d/emulate/commands". */
  commandTopic?: string;
  /** The PublisherId of the sensor messages. Default the bridge map's `source`. */
  publisher?: string;
  /** The DataSetWriterId of the sensor messages. Default 1. */
  dataSetWriter?: number;
}

/** The `emulate` section of a bridge map. */
export interface EmulateSection {
  commands?: EmulateCommand[];
  sensors?: EmulateSensor[];
  clock?: EmulateClock;
  mqtt?: EmulateMqtt;
}

const SECTION_KEYS = ['commands', 'sensors', 'clock', 'mqtt'];
const COMMAND_KEYS = ['kind', 'name', 'node', 'tag', 'at', 'modbus', 'opcua', 'invert', 'scale', 'offset', 'exits'];
const SENSOR_KEYS = ['kind', 'name', 'node', 'tag', 'at', 'modbus', 'opcua', 'codes', 'unknown', 'seq', 'load', 'scale', 'offset', 'empty'];
const ADDRESS_KEYS = ['unit', 'table', 'address', 'type', 'order'];
const FIELD_KEYS = ['publisher', 'writerGroup', 'dataSetWriter', 'field', 'nodeId'];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isText = (v: unknown, max: number = CONTROLLER_LIMITS.idLength): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const isInt = (v: unknown, lo: number, hi: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const unknownKeys = (w: string, v: Record<string, unknown>, keys: string[], out: string[]) => {
  for (const k of Object.keys(v)) if (!keys.includes(k)) out.push(`${w}: unknown key "${k.slice(0, 50)}" (it takes ${keys.join(', ')})`);
};

/** Check one Modbus address; `tables` are the tables it may be in. */
function checkAddress(w: string, v: unknown, out: string[], tables: readonly ModbusTable[]): void {
  if (!isObj(v)) {
    out.push(`${w} must be an object { unit, table, address, type }`);
    return;
  }
  unknownKeys(w, v, ADDRESS_KEYS, out);
  if (v.unit !== undefined && !isInt(v.unit, 0, 255)) out.push(`${w}.unit must be a whole number from 0 to 255, got ${JSON.stringify(v.unit)}`);
  if (!MODBUS_TABLES.includes(v.table as ModbusTable)) {
    out.push(`${w}.table must be one of ${tables.join(', ')}, got ${JSON.stringify(v.table)}`);
    return;
  }
  const table = v.table as ModbusTable;
  if (!tables.includes(table)) out.push(`${w}.table must be one of ${tables.join(', ')} here, got "${table}"${table === 'discrete' || table === 'input' ? ' (a controller cannot write discrete inputs or input registers)' : ''}`);
  if (!isInt(v.address, 0, 65535)) out.push(`${w}.address must be a whole number from 0 to 65535 (the offset, not a 40001-style number), got ${JSON.stringify(v.address)}`);
  const bits = table === 'coil' || table === 'discrete';
  if (v.type !== undefined && !MODBUS_TYPES.includes(v.type as ModbusType)) out.push(`${w}.type must be one of ${MODBUS_TYPES.join(', ')}, got ${JSON.stringify(v.type)}`);
  else if (v.type !== undefined && bits !== (v.type === 'bit')) out.push(`${w}.type: ${bits ? `a ${table} is one bit` : `a ${table} register is 16 bits or, as a pair, 32`}; "${String(v.type)}" does not fit`);
  const wide = v.type === 'uint32' || v.type === 'int32' || v.type === 'float32';
  if (v.order !== undefined && !WORD_ORDERS.includes(v.order as WordOrder)) out.push(`${w}.order must be one of ${WORD_ORDERS.join(', ')}, got ${JSON.stringify(v.order)}`);
  else if (v.order !== undefined && !wide) out.push(`${w}.order is only for two-register types (uint32, int32, float32)`);
  if (wide && isInt(v.address, 0, 65535) && v.address > 65534) out.push(`${w}.address: a two-register value at 65535 runs past the last register`);
}

function checkField(w: string, v: unknown, out: string[]): void {
  if (!isObj(v)) {
    out.push(`${w} must be an object { field } or { nodeId }`);
    return;
  }
  unknownKeys(w, v, FIELD_KEYS, out);
  const N = BRIDGE_LIMITS.nameLength;
  for (const k of ['publisher', 'writerGroup', 'field', 'nodeId']) if (v[k] !== undefined && !isText(v[k], N)) out.push(`${w}.${k} must be text of 1 to ${N} characters`);
  if (v.dataSetWriter !== undefined && !isInt(v.dataSetWriter, 0, 65535) && !isText(v.dataSetWriter, N)) out.push(`${w}.dataSetWriter must be a DataSetWriterId (0 to 65535) or a DataSetWriterName`);
  if ((v.field === undefined) === (v.nodeId === undefined)) out.push(`${w}: give one of field or nodeId`);
}

const WRITE_TABLES: readonly ModbusTable[] = ['coil', 'holding'];
const REGISTERS: readonly ModbusTable[] = ['holding', 'input'];

/**
 * Check the `emulate` section of a bridge map: its shape, not the ids in it
 * (PlantEmulator checks those against the scenario and the controller
 * mapping). Returns the problems as sentences naming the entry and field;
 * empty when it is fine.
 */
export function validateEmulateSection(section: unknown): string[] {
  const out: string[] = [];
  if (!isObj(section)) return ['emulate must be an object { commands, sensors, clock, mqtt }'];
  unknownKeys('emulate', section, SECTION_KEYS, out);
  const names = new Set<string>();
  const named = (w: string, name: string) => {
    if (names.has(name)) out.push(`${w}: the name "${name}" is used twice; give each command and sensor its own name`);
    names.add(name);
  };
  if (section.commands !== undefined) {
    if (!Array.isArray(section.commands)) out.push('emulate.commands must be a list [ { kind, node, modbus } ]');
    else if (section.commands.length > BRIDGE_LIMITS.points) out.push(`emulate.commands: ${section.commands.length} is more than the ${BRIDGE_LIMITS.points} allowed`);
    else
      section.commands.forEach((c, i) => {
        if (!isObj(c)) {
          out.push(`emulate.commands[${i}] must be an object { kind, node, modbus }`);
          return;
        }
        const label = isText(c.name) ? c.name : isText(c.tag) ? c.tag : isText(c.node) ? c.node : '';
        const w = `emulate.commands[${i}]${label ? ` (${label})` : ''}`;
        unknownKeys(w, c, COMMAND_KEYS, out);
        if (!EMULATE_COMMAND_KINDS.includes(c.kind as EmulateCommandKind)) {
          out.push(`${w}.kind must be one of ${EMULATE_COMMAND_KINDS.join(', ')}, got ${JSON.stringify(c.kind)}`);
          return;
        }
        const kind = c.kind as EmulateCommandKind;
        if (c.name !== undefined && !isText(c.name)) out.push(`${w}.name must be text of 1 to ${CONTROLLER_LIMITS.idLength} characters`);
        for (const k of ['node', 'tag']) if (c[k] !== undefined && !isText(c[k])) out.push(`${w}.${k} must be text of 1 to ${CONTROLLER_LIMITS.idLength} characters`);
        if (kind === 'output') {
          if (c.name === undefined) out.push(`${w}: an "output" needs a name`);
          if (c.node !== undefined || c.tag !== undefined) out.push(`${w}: an "output" drives nothing in the model, so it takes no node or tag`);
        } else if ((c.node === undefined) === (c.tag === undefined)) out.push(`${w}: give one of node or tag (what the command drives)`);
        const name = isText(c.name) ? c.name : `${isText(c.tag) ? c.tag : String(c.node)}.${kind}`;
        named(w, name);
        if (c.modbus === undefined && c.opcua === undefined) out.push(`${w}: give modbus, opcua or both (where the controller writes it)`);
        if (c.modbus !== undefined) {
          checkAddress(`${w}.modbus`, c.modbus, out, kind === 'speed' || kind === 'divert' ? ['holding'] : WRITE_TABLES);
          if (kind === 'divert' && isObj(c.modbus) && (c.modbus.type === 'float32')) out.push(`${w}.modbus.type: a divert code is a whole number, not float32`);
        }
        if (c.opcua !== undefined) checkField(`${w}.opcua`, c.opcua, out);
        if (c.at !== undefined) {
          if (kind !== 'stopper') out.push(`${w}: only a "stopper" takes at`);
          else if (!(isNum(c.at) && c.at >= 0)) out.push(`${w}.at must be metres from the track's start, 0 or more`);
        }
        if (c.invert !== undefined) {
          if (kind !== 'run' && kind !== 'start' && kind !== 'stopper') out.push(`${w}: only run, start and stopper take invert`);
          else if (typeof c.invert !== 'boolean') out.push(`${w}.invert must be true or false`);
        }
        for (const k of ['scale', 'offset'])
          if (c[k] !== undefined) {
            if (kind !== 'speed') out.push(`${w}: only a "speed" takes ${k}`);
            else if (!isNum(c[k]) || (k === 'scale' && c[k] === 0)) out.push(`${w}.${k} must be a finite number${k === 'scale' ? ', not 0' : ''}`);
          }
        if (c.exits !== undefined) {
          if (kind !== 'divert') out.push(`${w}: only a "divert" takes exits`);
          else if (!isObj(c.exits)) out.push(`${w}.exits must be an object { code: exit id }`);
          else
            for (const [code, id] of Object.entries(c.exits)) {
              if (!/^(0|[1-9]\d{0,4})$/.test(code) || Number(code) > 65535) out.push(`${w}.exits: the code "${code.slice(0, 50)}" must be a whole number from 0 to 65535 written plainly`);
              if (!isText(id)) out.push(`${w}.exits["${code.slice(0, 50)}"] must be a scenario id`);
            }
        }
      });
  }
  if (section.sensors !== undefined) {
    if (!Array.isArray(section.sensors)) out.push('emulate.sensors must be a list [ { kind, tag, modbus } ]');
    else if (section.sensors.length > BRIDGE_LIMITS.points) out.push(`emulate.sensors: ${section.sensors.length} is more than the ${BRIDGE_LIMITS.points} allowed`);
    else
      section.sensors.forEach((s, i) => {
        if (!isObj(s)) {
          out.push(`emulate.sensors[${i}] must be an object { kind, tag, modbus }`);
          return;
        }
        const label = isText(s.name) ? s.name : isText(s.tag) ? s.tag : isText(s.node) ? s.node : '';
        const w = `emulate.sensors[${i}]${label ? ` (${label})` : ''}`;
        unknownKeys(w, s, SENSOR_KEYS, out);
        if (!EMULATE_SENSOR_KINDS.includes(s.kind as EmulateSensorKind)) {
          out.push(`${w}.kind must be one of ${EMULATE_SENSOR_KINDS.join(', ')}, got ${JSON.stringify(s.kind)}`);
          return;
        }
        const kind = s.kind as EmulateSensorKind;
        if (s.name !== undefined && !isText(s.name)) out.push(`${w}.name must be text of 1 to ${CONTROLLER_LIMITS.idLength} characters`);
        for (const k of ['node', 'tag']) if (s[k] !== undefined && !isText(s[k])) out.push(`${w}.${k} must be text of 1 to ${CONTROLLER_LIMITS.idLength} characters`);
        if ((s.node === undefined) === (s.tag === undefined)) out.push(`${w}: give one of node or tag`);
        named(w, isText(s.name) ? s.name : isText(s.tag) ? s.tag : `${String(s.node)}.${kind}`);
        if (s.modbus === undefined && s.opcua === undefined) out.push(`${w}: give modbus, opcua or both (where the value is served)`);
        if (s.modbus !== undefined) checkAddress(`${w}.modbus`, s.modbus, out, REGISTERS);
        if (s.opcua !== undefined) checkField(`${w}.opcua`, s.opcua, out);
        if (s.at !== undefined && (kind !== 'scan' || !(isNum(s.at) && s.at >= 0))) out.push(kind !== 'scan' ? `${w}: only a "scan" takes at` : `${w}.at must be metres from the track's start, 0 or more`);
        for (const k of ['codes', 'unknown', 'seq', 'load']) if (s[k] !== undefined && kind !== 'scan') out.push(`${w}: only a "scan" takes ${k}`);
        for (const k of ['scale', 'offset', 'empty']) if (s[k] !== undefined && kind !== 'position') out.push(`${w}: only a "position" takes ${k}`);
        if (kind === 'scan') {
          if (s.codes !== undefined) {
            if (!isObj(s.codes)) out.push(`${w}.codes must be an object { destination id: code }`);
            else for (const [id, code] of Object.entries(s.codes)) if (!isInt(code, 0, 65535)) out.push(`${w}.codes["${id.slice(0, 50)}"] must be a whole number from 0 to 65535`);
          }
          if (s.unknown !== undefined && !isInt(s.unknown, 0, 65535)) out.push(`${w}.unknown must be a whole number from 0 to 65535`);
          for (const k of ['seq', 'load'])
            if (s[k] !== undefined) {
              checkAddress(`${w}.${k}`, s[k], out, REGISTERS);
              if (isObj(s[k]) && s[k].type !== undefined && s[k].type !== 'uint16') out.push(`${w}.${k}.type: it is one uint16 register`);
            }
        }
        if (kind === 'position') {
          if (s.scale !== undefined && !(isNum(s.scale) && s.scale !== 0)) out.push(`${w}.scale must be a finite number, not 0`);
          if (s.offset !== undefined && !isNum(s.offset)) out.push(`${w}.offset must be a finite number`);
          if (s.empty !== undefined && !isNum(s.empty)) out.push(`${w}.empty must be a finite number`);
        }
      });
  }
  if (section.clock !== undefined) {
    if (!isObj(section.clock)) out.push('emulate.clock must be an object { step, time, case }');
    else {
      unknownKeys('emulate.clock', section.clock, ['step', 'time', 'case'], out);
      for (const k of ['step', 'time', 'case'] as const) {
        const io = section.clock[k];
        if (io === undefined) continue;
        const w = `emulate.clock.${k}`;
        if (!isObj(io)) {
          out.push(`${w} must be an object { modbus, opcua }`);
          continue;
        }
        unknownKeys(w, io, ['modbus', 'opcua'], out);
        if (io.modbus === undefined && io.opcua === undefined) out.push(`${w}: give modbus, opcua or both`);
        if (io.modbus !== undefined) {
          checkAddress(`${w}.modbus`, io.modbus, out, k === 'step' ? ['holding'] : REGISTERS);
          if (k === 'step' && isObj(io.modbus) && io.modbus.type !== undefined && io.modbus.type !== 'uint16') out.push(`${w}.modbus.type: the step register is one uint16`);
          if (k !== 'step' && isObj(io.modbus) && io.modbus.type === 'float32') out.push(`${w}.modbus.type: a whole number, not float32`);
        }
        if (io.opcua !== undefined) checkField(`${w}.opcua`, io.opcua, out);
      }
    }
  }
  if (section.mqtt !== undefined) {
    const m = section.mqtt;
    if (!isObj(m)) out.push('emulate.mqtt must be an object { sensorTopic, commandTopic, publisher, dataSetWriter }');
    else {
      unknownKeys('emulate.mqtt', m, ['sensorTopic', 'commandTopic', 'publisher', 'dataSetWriter'], out);
      if (m.sensorTopic !== undefined && !(isText(m.sensorTopic, 65535) && !/[+#]/.test(m.sensorTopic))) out.push('emulate.mqtt.sensorTopic must be a topic to publish to (no + or # wildcards)');
      if (m.commandTopic !== undefined && !isText(m.commandTopic, 65535)) out.push('emulate.mqtt.commandTopic must be a topic');
      if (m.publisher !== undefined && !isText(m.publisher, BRIDGE_LIMITS.nameLength)) out.push(`emulate.mqtt.publisher must be text of 1 to ${BRIDGE_LIMITS.nameLength} characters`);
      if (m.dataSetWriter !== undefined && !isInt(m.dataSetWriter, 0, 65535)) out.push('emulate.mqtt.dataSetWriter must be a whole number from 0 to 65535');
    }
  }
  return out;
}

/**
 * Check a bridge map for emulation: the bridge map itself (validateBridgeMap)
 * and its `emulate` section. Returns the problems as sentences; empty when it
 * is fine. Ids are checked when a PlantEmulator is made.
 */
export function validateEmulationMap(map: unknown): string[] {
  const out = validateBridgeMap(map);
  if (isObj(map) && map.emulate !== undefined) out.push(...validateEmulateSection(map.emulate));
  return out;
}

