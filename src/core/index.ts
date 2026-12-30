export { Simulation, type SimulationOptions, type Stepper } from './simulation.js';
export { Timeline, type ScenarioBuilder, type TimelineOptions, type CheckpointOptions } from './timeline.js';
export { Track, type TrackOptions, type BlockedPolicy, type MergePolicy, type Router } from './track.js';
export { Path, PathBuilder } from './path.js';
export { Load, type LoadInit, type LoadSize, type FlowNode, type HistoryEntry, type BusySource, type Failable, type FailableParts } from './load.js';
export { Metrics, Stat, BusyTracker } from './metrics.js';
export { Rng, streamSeed } from './rng.js';
export { THREE_RANGE, isMissingThree, missingThreeMessage } from './need-three.js';
export { EventQueue, type ScheduledEvent } from './events.js';
export { Mover, travelTime, travelledAt, type MotionLimits } from './motion.js';
export { type Vec3, type Pose, type Frame, vec3, pose, setPose, toWorld, distance, DEG } from './math.js';
export { Source, type SourceOptions } from './equipment/source.js';
export { Sink, type SinkOptions } from './equipment/sink.js';
export { Station, type StationOptions } from './equipment/station.js';
export {
  StorageAisle,
  type StorageAisleOptions,
  type HandlerSpec,
  type AisleSpot,
  type SlotAddress,
  type StoragePolicy,
  type LiftDecision,
  type ShuttleDecision,
  type StoreOption,
  type RetrieveOption,
  type FrontLaneOptions,
  type AisleFrontLane,
  type AisleShuttleBand,
  type AisleShuttleState,
  type AisleLiftRoles,
} from './equipment/storage.js';
export {
  AISLE_WORK_THRESHOLD,
  type AisleLimits,
  type AisleTimeSplit,
  type AisleMemberLimits,
  type AisleGroupLimits,
  type AisleRates,
  type AisleGroup,
} from './equipment/storage-limits.js';
export { LoopSorter, SorterInduct, type LoopSorterOptions, type InductOptions, type ChuteOptions, type SorterPolicy } from './equipment/sorter.js';
export { Workstation, WorkstationPort, type WorkstationOptions } from './equipment/workstation.js';
export {
  Fleet,
  FleetPickup,
  FleetDropoff,
  type FleetOptions,
  type PickupOptions,
  type DropoffOptions,
  type Vehicle,
  type VehicleKind,
  type VehicleState,
  type FleetPolicy,
  type FleetPickupView,
  type FleetAssignObservation,
} from './equipment/fleet.js';
export { Palletizer, Depalletizer, palletPattern, type PalletStack, type PalletizerOptions, type DepalletizerOptions } from './equipment/palletizer.js';
export { DOCK_HEIGHT, TruckDock, type TruckDockOptions } from './equipment/dock.js';
export { VerticalLift, LiftInlet, type VerticalLiftOptions } from './equipment/lift.js';
export { liftGroup, liftGroupsOf, registerLiftGroupRule, liftGroupRules, type LiftGroup, type LiftGroupOptions, type LiftGroupRule, type LiftGroupChoice, type LiftGroupCandidate, type LiftGroupReport } from './lift-groups.js';
export { Crew, type CrewOptions, type CrewTask, type CrewMember, type CrewPolicy, type WaitingTask } from './equipment/crew.js';
export { Buffer, type BufferOptions } from './equipment/buffer.js';

export { type Dist, type AnyDist, type CheckDistOptions, sample, mean as distMean, checkDist } from './dist.js';
export {
  RateProfile,
  SkuSampler,
  skuName,
  OrderStream,
  PickRelease,
  type SkuMix,
  type Order,
  type OrderLine,
  type OrderStreamOptions,
  type PickReleaseOptions,
  type ReleasePolicy,
  type ReleaseTarget,
} from './demand.js';
export { Failures, failures, type FailureTarget, type FailureEvent, type RandomFailureOptions, type RandomFailureHandle } from './failures.js';
export { Monitor, monitor, type HeatKind, type MonitorOptions } from './monitor.js';
export { busyTotals, markBusy, utilisationReport, ShiftingBottleneck, type BusyMark, type BusyShare, type ShiftingOptions, type BottleneckShare } from './bottleneck.js';
export { RESOURCE_STATES, type ResourceState, type StateSegment, type StateSummary, type StateLog, type StateRecorder, type RecordStatesOptions } from './states.js';
export { recordStates, summarizeStates, statesCSV, stateSummaryCSV } from './state-recorder.js';
export * from './collide/index.js';
export { KpiRecorder, toCSV, historyCSV, summary, type KpiDef, type KpiUnit, type KpiRow, type StatSummary } from './export.js';
export type { Activity, ActivityWork, SimEvents, HistoryRow } from './simulation.js';
export { equipmentPose, type EquipmentPose, type VehiclePose, type FleetPose, type DockPose, type SorterPose, type StoragePose, type ShuttlePose, type StackerPose, type LoadHandlerPose, type WorkstationPose } from './pose.js';
export * from '../scenario/index.js';

export const VERSION = '1.8.0';
export { LiveFleet, type LiveFleetOptions, type LiveVehicle, type VehicleReport } from './live.js';
export { vda5050Report, vda5050Topic, type Vda5050State, type Vda5050Options } from './vda5050.js';
export { connectWebSocket, connectMqtt, mqttConnect, mqttSubscribe, type LiveConnection, type ConnectOptions, type MqttOptions } from './connect.js';

export { decisionContext, registerPolicy, makePolicy, policyNames, hasPolicy, type DecisionContext, type PolicyKind, type PolicyRef } from './policy.js';
export { fleetNearestIdle, fleetNearestLoad, fleetRandom, crewNearest, crewNearestTask, crewFifo, releaseLeastAssigned, releaseRoundRobin, storageLeastBusy, storageNearFront, storageOutboundFirst, sorterNearest, sorterRandom } from './policies.js';
export { ProximityMonitor, type ProximityOptions, type NearMiss } from './proximity.js';
export { choiceFeatures, CHOICE_FEATURES, mlpScore, checkMlp, scoringPolicy, linearPolicy, mlpPolicy, type Choices, type LearnedPoint, type MlpSpec } from './learned.js';
export { assignView, chooseTaskView, stationView, type AssignView, type ChooseTaskView, type StationView } from './views.js';
