// JSON Schema of the bridge map (schema/bridge-map-v1.json, written by
// `npm run scenarios`). validateBridgeMap checks the same and more (word order
// only for two-register types, a bit within the value); keep the two in step.
import { CONTROLLER_LIMITS, EQUIPMENT_STATES, STATION_STATES } from '../messages.js';
import { emulateSectionSchema } from '../../emulate/section-schema.js';
import { BRIDGE_LIMITS, MODBUS_TABLES, MODBUS_TYPES, OPCUA_CLIENT_LIMITS, OPCUA_SECURITY_MODES, OPCUA_SECURITY_POLICIES, WORD_ORDERS } from './bridge-map.js';

const id = { type: 'string', minLength: 1, maxLength: CONTROLLER_LIMITS.idLength };
const nameText = { type: 'string', minLength: 1, maxLength: BRIDGE_LIMITS.nameLength };
const seconds = (min: number, max: number, description: string) => ({ type: 'number', minimum: min, maximum: max, description });

const modbusAddress = {
  type: 'object',
  additionalProperties: false,
  required: ['table', 'address'],
  description: 'Where a value is on a Modbus TCP server.',
  properties: {
    unit: { type: 'integer', minimum: 0, maximum: 255, description: 'Unit id (slave id). Default 1.' },
    table: { enum: [...MODBUS_TABLES], description: 'coil (FC1), discrete (FC2), holding (FC3) or input (FC4).' },
    address: { type: 'integer', minimum: 0, maximum: 65535, description: 'Address from 0: the offset in the request, not a 40001-style number.' },
    type: { enum: [...MODBUS_TYPES], description: 'bit (coils and discrete inputs), uint16 (default for registers), int16, or two registers as uint32, int32, float32.' },
    order: { enum: [...WORD_ORDERS], description: 'Byte order of a two-register value, A most significant: ABCD (default, high word first), CDAB (low word first), BADC, DCBA.' },
  },
};

const pubsubField = {
  type: 'object',
  additionalProperties: false,
  description: 'Which OPC UA PubSub field (JSON, Part 14) holds the value. Matched on what is given.',
  oneOf: [{ required: ['field'] }, { required: ['nodeId'] }],
  properties: {
    publisher: { ...nameText, description: 'PublisherId, compared as text.' },
    writerGroup: { ...nameText, description: 'WriterGroupName.' },
    dataSetWriter: { oneOf: [{ type: 'integer', minimum: 0, maximum: 65535 }, nameText], description: 'DataSetWriterId (a number) or DataSetWriterName (text).' },
    field: { ...nameText, description: "The field's name in the Payload." },
    nodeId: { ...nameText, description: 'Or the node id the field is published from (a field of that name, or one whose metadata carries it).' },
  },
};

const opcuaNode = {
  type: 'object',
  additionalProperties: false,
  required: ['nodeId'],
  description: 'A node on an OPC UA server, read with the OPC UA client through a subscription.',
  properties: {
    nodeId: {
      type: 'string',
      minLength: 1,
      maxLength: OPCUA_CLIENT_LIMITS.nodeIdLength,
      pattern: '^(?:(?:ns=\\d{1,5}|nsu=[^;]{1,500});)?(?:i=\\d{1,10}|s=[\\s\\S]+|g=[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}|b=[A-Za-z0-9+/]+={0,2})$',
      description: 'The node id: "ns=2;s=Line1.CV01.State", "ns=3;i=1001", or "nsu=<namespace URI>;s=..." (the index looked up on the server).',
    },
    samplingInterval: seconds(0, 3600, "Seconds between samples of this node. Default the connection's samplingInterval."),
  },
};

const codes = (values: unknown, description: string) => ({ type: 'object', description, propertyNames: { minLength: 1, maxLength: CONTROLLER_LIMITS.idLength }, additionalProperties: values });

/**
 * `props` with `extra` put in after the key `after`, typed as `props`: the analog fields were added
 * since 1.0, and the exported schema constant's type stays 1.0's (the API check: additions only).
 */
function insertAfter<T extends object>(props: T, after: keyof T, extra: Record<string, unknown>): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    out[k] = v;
    if (k === after) Object.assign(out, extra);
  }
  return out as T;
}

const analogProperties: Record<string, unknown> = {
  analog: { ...id, description: "Or, for kind analog, the analog value's name." },
  unit: { type: 'string', minLength: 1, maxLength: CONTROLLER_LIMITS.unitLength, description: 'Analog: the unit ("m/s", "kW"), sent with each message.' },
};

const point = {
  type: 'object',
  additionalProperties: false,
  required: ['kind'],
  allOf: [{ oneOf: [{ required: ['tag'] }, { required: ['node'] }, { required: ['counter'] }, { required: ['analog'] }] }, { oneOf: [{ required: ['modbus'] }, { required: ['opcua'] }, { required: ['opcuaNode'] }] }],
  properties: insertAfter(
    {
      kind: { enum: ['state', 'station', 'occupancy', 'counter', 'analog'], description: 'The controller message it becomes.' },
      tag: { ...id, description: 'A tag in the controller mapping.' },
      node: { ...id, description: 'Or a scenario id.' },
      counter: { ...id, description: 'Or, for kind counter, a counter name.' },
      modbus: modbusAddress,
      opcua: pubsubField,
      opcuaNode,
      bit: { type: 'integer', minimum: 0, maximum: 31, description: 'Pick one bit (0 least significant) out of a whole-number value.' },
      scale: { type: 'number', description: 'value = raw × scale + offset. Default 1.' },
      offset: { type: 'number', description: 'Default 0.' },
      invert: { type: 'boolean', description: 'Occupancy: 0 means occupied.' },
      states: codes({ enum: [...new Set<string>([...EQUIPMENT_STATES, ...STATION_STATES])] }, 'Value codes → states ("3": "faulted"). Without one, the code is sent as it is.'),
      reason: {
        type: 'object',
        additionalProperties: false,
        description: 'State and station: where the reason (fault code) is read.',
        oneOf: [{ required: ['modbus'] }, { required: ['opcua'] }, { required: ['opcuaNode'] }],
        properties: {
          modbus: modbusAddress,
          opcua: pubsubField,
          opcuaNode,
          none: { oneOf: [{ type: 'number' }, { type: 'string', maxLength: CONTROLLER_LIMITS.idLength }], description: 'The value meaning no reason. Default 0.' },
          reasons: codes({ type: 'string', maxLength: CONTROLLER_LIMITS.reasonLength }, 'Codes → text. Without one, the code is sent as it is.'),
        },
      },
    },
    'counter',
    analogProperties,
  ),
};

/** JSON Schema of a bridge map (schema/bridge-map-v1.json). */
export const bridgeMapJsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://github.com/davidscotttufts/openflow3d/schema/bridge-map-v1.json',
  title: 'openflow3d controller bridge map',
  description: 'Which Modbus TCP address, OPC UA PubSub field or OPC UA server node is which tag, and how to decode it into controller messages (docs/live-bridges.md).',
  type: 'object',
  additionalProperties: false,
  required: ['version', 'source', 'points'],
  properties: {
    $schema: { type: 'string' },
    version: { const: 1 },
    name: { type: 'string' },
    source: { ...id, description: 'The source of every message the bridge makes.' },
    heartbeat: seconds(0, 86400, 'Seconds between re-sending every value. Default 0 (off).'),
    modbus: {
      type: 'object',
      additionalProperties: false,
      required: ['host'],
      description: 'Where to poll, for points read over Modbus TCP. Read-only: function codes 1 to 4.',
      properties: {
        host: { type: 'string', minLength: 1, maxLength: 253 },
        port: { type: 'integer', minimum: 1, maximum: 65535, description: 'Default 502.' },
        every: seconds(0.01, 3600, 'Seconds between polls. Default 1.'),
        timeout: seconds(0.01, 60, 'Seconds to wait for each reply. Default 1.'),
        timeoutsBeforeReconnect: { type: 'integer', minimum: 1, maximum: 1000, description: 'Default 3.' },
        maxRegisters: { type: 'integer', minimum: 1, maximum: BRIDGE_LIMITS.registersPerRequest, description: 'Registers per request. Default 125.' },
        maxBits: { type: 'integer', minimum: 1, maximum: BRIDGE_LIMITS.bitsPerRequest, description: 'Coils or inputs per request. Default 2000.' },
        gap: { type: 'integer', minimum: 0, maximum: BRIDGE_LIMITS.registersPerRequest, description: 'Unused addresses a request may read across. Default 0.' },
        retry: {
          type: 'object',
          additionalProperties: false,
          properties: { min: seconds(0.01, 3600, 'Default 0.5.'), max: seconds(0.01, 3600, 'Default 30.') },
        },
      },
    },
    opcua: {
      type: 'object',
      additionalProperties: false,
      required: ['url', 'topics'],
      description: 'Where to subscribe, for points read from OPC UA PubSub JSON over MQTT.',
      properties: {
        url: { type: 'string', pattern: '^wss?://' },
        topics: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
      },
    },
    opcuaClient: {
      type: 'object',
      additionalProperties: false,
      required: ['endpoint'],
      description: 'Which OPC UA server to read (binary protocol, opc.tcp), for points with opcuaNode. Read-only. No credentials here: the host passes them.',
      properties: {
        endpoint: { type: 'string', pattern: '^opc\\.tcp://[^@/]+(/.*)?$', maxLength: OPCUA_CLIENT_LIMITS.endpointLength, description: 'opc.tcp://host:4840, with no user name or password.' },
        securityPolicy: { enum: [...OPCUA_SECURITY_POLICIES], description: 'Default None (tests and closed networks only).' },
        securityMode: { enum: [...OPCUA_SECURITY_MODES], description: 'None (with policy None), Sign or SignAndEncrypt.' },
        publishingInterval: seconds(0.01, 3600, "Seconds between the server's notifications. Default 0.5."),
        samplingInterval: seconds(0, 3600, 'Seconds between samples of each node. Default 0.25.'),
        queueSize: { type: 'integer', minimum: 1, maximum: OPCUA_CLIENT_LIMITS.queueSize, description: 'Changes kept per node between notifications. Default 10.' },
        keepAliveCount: { type: 'integer', minimum: 1, maximum: 1000, description: 'Publishing intervals before a keep-alive. Default 10.' },
        timeout: seconds(0.1, 300, 'Seconds to connect and open a session. Default 10.'),
        retry: {
          type: 'object',
          additionalProperties: false,
          properties: { min: seconds(0.01, 3600, 'Default 0.5.'), max: seconds(0.01, 3600, 'Default 30.') },
        },
      },
    },
    points: { type: 'array', minItems: 1, maxItems: BRIDGE_LIMITS.points, items: point },
  },
};

// The plant emulator's section (openflow3d/emulate, docs/emulate.md). Added to the object after it is
// made, so the exported constant's type stays as it was (the API is frozen: additions only).
(bridgeMapJsonSchema.properties as Record<string, unknown>).emulate = emulateSectionSchema(modbusAddress, pubsubField);
