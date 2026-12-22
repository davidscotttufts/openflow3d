// JSON Schema of the bridge map's `emulate` section, part of
// schema/bridge-map-v1.json (src/live/node/schema.ts adds it).
// validateEmulateSection checks the same and more; keep the two in step.
// Only constants here, so the live bridge's schema can use it.
import { CONTROLLER_LIMITS } from '../live/messages.js';
import { EMULATE_COMMAND_KINDS, EMULATE_SENSOR_KINDS } from './map.js';

const id = { type: 'string', minLength: 1, maxLength: CONTROLLER_LIMITS.idLength };

/** The `emulate` section's schema, built from the bridge map's own address and field schemas. */
export function emulateSectionSchema(modbusAddress: Record<string, unknown>, pubsubField: Record<string, unknown>): Record<string, unknown> {
  const io = { type: 'object', additionalProperties: false, anyOf: [{ required: ['modbus'] }, { required: ['opcua'] }], properties: { modbus: modbusAddress, opcua: pubsubField } };
  return {
    type: 'object',
    additionalProperties: false,
    description: 'Plant emulation (openflow3d/emulate, docs/emulate.md): the commands a controller writes, sensors only an emulated plant gives, the clock of lockstep runs and the MQTT topics. The live bridge does not read it.',
    properties: {
      commands: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['kind'],
          anyOf: [{ required: ['modbus'] }, { required: ['opcua'] }],
          properties: {
            kind: { enum: [...EMULATE_COMMAND_KINDS], description: 'run (motor on/off), speed (m/s = raw × scale + offset), divert (exit code), start (a station takes a load on a rising edge), stopper (up holds loads), output (recorded only: an alarm coil).' },
            name: { ...id, description: 'The name test cases use. Default <tag or node>.<kind>; needed for an output.' },
            node: { ...id, description: 'The track (a station for start) it drives.' },
            tag: { ...id, description: 'Or a tag in the controller mapping that names it.' },
            at: { type: 'number', minimum: 0, description: 'stopper: metres from the track start.' },
            modbus: modbusAddress,
            opcua: pubsubField,
            invert: { type: 'boolean', description: 'run, start, stopper: 0 means on.' },
            scale: { type: 'number', description: 'speed: m/s = raw × scale + offset. Default 1.' },
            offset: { type: 'number', description: 'speed: default 0.' },
            exits: { type: 'object', description: 'divert: codes → exit ids. Default the tag\'s exits, else "1" the first exit, "2" the second. A code with no exit holds the load.', propertyNames: { pattern: '^(0|[1-9][0-9]{0,4})$' }, additionalProperties: id },
          },
        },
      },
      sensors: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['kind'],
          anyOf: [{ required: ['modbus'] }, { required: ['opcua'] }],
          properties: {
            kind: { enum: [...EMULATE_SENSOR_KINDS], description: 'scan (destination code of the last load past a scanner) or position (metres along the track of its front load).' },
            name: id,
            node: id,
            tag: id,
            at: { type: 'number', minimum: 0, description: 'scan: metres from the track start.' },
            modbus: modbusAddress,
            opcua: pubsubField,
            codes: { type: 'object', description: 'scan: destination ids → codes.', additionalProperties: { type: 'integer', minimum: 0, maximum: 65535 } },
            unknown: { type: 'integer', minimum: 0, maximum: 65535, description: 'scan: the code for no or an unlisted destination. Default 0.' },
            seq: { ...modbusAddress, description: 'scan: a register counting the scans.' },
            load: { ...modbusAddress, description: "scan: a register with the load's id (low 16 bits)." },
            scale: { type: 'number', description: 'position: raw = (metres − offset) / scale. Default 1.' },
            offset: { type: 'number' },
            empty: { type: 'number', description: 'position: the raw value while the track is empty. Default 65535.' },
          },
        },
      },
      clock: {
        type: 'object',
        additionalProperties: false,
        properties: {
          step: { ...io, description: 'Lockstep: the controller writes a number of steps here; the plant moves that far before the write is answered.' },
          time: { ...io, description: 'Plant time in milliseconds (uint32 unless the address gives a type).' },
          case: { ...io, description: 'The test case running, from 1; 0 outside a test run.' },
        },
      },
      mqtt: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sensorTopic: { type: 'string', minLength: 1, pattern: '^[^+#]*$', description: 'Default openflow3d/emulate/sensors.' },
          commandTopic: { type: 'string', minLength: 1, description: 'Default openflow3d/emulate/commands.' },
          publisher: { type: 'string', minLength: 1, maxLength: 200, description: "PublisherId of the sensor messages. Default the map's source." },
          dataSetWriter: { type: 'integer', minimum: 0, maximum: 65535, description: 'Default 1.' },
        },
      },
    },
  };
}

