// openflow3d/live/node: controller-protocol bridges for LiveConveyor
// (docs/live-bridges.md). A Modbus TCP poller (node:net, read-only) and an
// OPC UA PubSub JSON bridge over MQTT turn a PLC's registers, coils and
// published fields into controller messages; a webhook receiver and a CSV drop
// folder watcher take warehouse event feeds (LiveSite, docs/live-site.md). Its
// own entry point because browsers cannot open TCP connections or read folders:
// nothing here is in a page script.
export {
  BRIDGE_LIMITS,
  MODBUS_TABLES,
  MODBUS_TYPES,
  WORD_ORDERS,
  assertBridgeMap,
  decodeRegisters,
  encodeRegisters,
  pointValue,
  validateBridgeMap,
  type BridgeMap,
  type BridgePoint,
  type ModbusAddress,
  type ModbusConnection,
  type ModbusTable,
  type ModbusType,
  type PubSubConnection,
  type PubSubField,
  type RawValue,
  type ReasonSource,
  type WordOrder,
} from './bridge-map.js';
export { BridgeEmitter, type BridgeEmitterOptions, type BridgeEmitterStats, type BridgeProblem } from './emitter.js';
export {
  MODBUS_EXCEPTIONS,
  MODBUS_READ_FUNCTIONS,
  ModbusFrameError,
  ModbusPoller,
  modbusReadRequest,
  parseModbusFrame,
  planModbusReads,
  readModbusResponse,
  type ModbusFrame,
  type ModbusPollerOptions,
  type ModbusPollerStats,
  type ModbusRequest,
} from './modbus.js';
export { SimulatedModbusPlc, type SimulatedModbusPlcOptions, type SimulatedPlcFaults, type SimulatedPlcRequest } from './modbus-sim.js';
export {
  OpcUaPubSubBridge,
  parseOpcUaPubSub,
  statusSeverity,
  unwrapPubSubValue,
  type OpcUaPubSubBridgeOptions,
  type OpcUaPubSubStats,
  type PubSubDataSet,
  type PubSubFieldValue,
  type PubSubParsed,
} from './pubsub.js';
export { bridgeMapJsonSchema } from './schema.js';
export { dropFolderWatcher, webhookReceiver, type DropFolderOptions, type DropFolderStats, type DropFolderWatcher, type WebhookOptions, type WebhookReceiver, type WebhookStats } from './feeds.js';
