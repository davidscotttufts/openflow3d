// openflow3d/emulate: plant emulation for virtual commissioning
// (docs/emulate.md). The simulation plays the plant so control code can be
// tested before go-live: it serves sensors (photo-eyes, zones, positions,
// scans, equipment and station states, counters) and takes actuator commands
// (motor run and speed, divert, station start, stopper) over a Modbus TCP
// server or OPC UA PubSub JSON over MQTT, in lockstep with the controller's
// clock, in real time, or with a scan-cycle model; it injects sensor faults,
// jams and motor faults, and checks the controller's responses against test
// cases. Node only (the Modbus server uses node:net). A test tool: never
// point it at a plant's network.
export {
  EMULATE_COMMAND_KINDS,
  EMULATE_SENSOR_KINDS,
  validateEmulateSection,
  validateEmulationMap,
  type EmulateClock,
  type EmulateCommand,
  type EmulateCommandKind,
  type EmulateIo,
  type EmulateMqtt,
  type EmulateSection,
  type EmulateSensor,
  type EmulateSensorKind,
} from './map.js';
export {
  EMULATE_FAULT_TYPES,
  EMULATE_STATE_CODES,
  PlantEmulator,
  type ActiveFault,
  type EmulateCommandEvent,
  type EmulateFault,
  type PlantEmulatorOptions,
  type PlantEmulatorStats,
} from './plant.js';
export {
  MODBUS_SERVER_FUNCTIONS,
  ModbusClient,
  ModbusEmulatorServer,
  ModbusException,
  answerModbus,
  type ModbusClientOptions,
  type ModbusEmulatorServerOptions,
  type ModbusEmulatorServerStats,
} from './modbus-server.js';
export { MqttEmulatorLink, mqttPublish, type MqttEmulatorLinkOptions, type MqttEmulatorLinkStats } from './mqtt.js';
export {
  EMULATOR_TEST_LIMITS,
  emulatorJunitXml,
  evaluateCase,
  runEmulatorTests,
  scheduleFaults,
  validateEmulatorTests,
  type EmulatorCaseFault,
  type EmulatorCaseResult,
  type EmulatorExpectation,
  type EmulatorExpectationResult,
  type EmulatorTestCase,
  type EmulatorTestFile,
  type EmulatorTestReport,
  type EmulatorTestRunOptions,
} from './cases.js';
export { emulatorTestsJsonSchema } from './schema.js';
