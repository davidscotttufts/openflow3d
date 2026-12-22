// openflow3d/fleet-control (experimental): turn the simulation's dispatch
// decisions into VDA 5050 orders and instant actions over MQTT, behind safety
// guards. Off by default and dry-run first: nothing is published unless the
// host sets `enabled: true` and `mode: 'live'`. Built and tested only against
// simulated vehicles and a local test broker; read the safety section of
// docs/fleet-control.md before pointing it at anything else. Browser-safe: no
// Node modules. Not part of openflow3d.js or any page bundle.
export {
  FleetController,
  insidePolygon,
  type AuditEntry,
  type AuditOutcome,
  type FleetAlarm,
  type FleetAlarmKind,
  type FleetControlLimits,
  type FleetControlOptions,
  type FleetControlWatchdog,
  type FleetVehicleRef,
  type GeofenceZone,
  type OrderApprovalRequest,
  type RateLimit,
  type SendResult,
} from './controller.js';
export { FleetOrderBridge, type FleetOrderBridgeOptions } from './bridge.js';
export {
  VDA5050_VERSION,
  orderBodyProblems,
  parseVda5050Topic,
  releasedCount,
  vda5050ControlTopic,
  type FleetInstantAction,
  type Vda5050Action,
  type Vda5050ActionParameter,
  type Vda5050Connection,
  type Vda5050Edge,
  type Vda5050Header,
  type Vda5050InstantActions,
  type Vda5050Node,
  type Vda5050NodePosition,
  type Vda5050Order,
  type Vda5050TopicParts,
  type Vda5050VehicleState,
} from './messages.js';
export { SimulatedVda5050Vehicle, type SimulatedVehicleOptions } from './sim-vehicle.js';
export {
  MemoryBroker,
  connectVda5050Mqtt,
  mqttPublish,
  readMqttPacket,
  topicMatches,
  type Vda5050MqttOptions,
  type Vda5050MqttTransport,
  type Vda5050Transport,
} from './transport.js';
