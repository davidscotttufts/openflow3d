// Named signals from a simulation's equipment, for signal drivers. It only
// reads what the engine already offers, with `equipmentPose` for the moving
// parts (forks, doors, trays, load arms, the picking cycle): nothing in the
// core is changed, and reading changes no result.
import { type EquipmentPose, type LoadHandlerPose, type Simulation, type VehiclePose, Fleet, LoopSorter, Palletizer, Station, StorageAisle, TruckDock, VerticalLift, Workstation, WorkstationPort, equipmentPose } from '../core/index.js';

/**
 * The signals each kind of equipment gives, by name, with what they mean.
 * `<i>` is a number from 0. In `simulationSignals` each has the node's id and
 * a dot in front: `lift.height`.
 */
export const RIG_EQUIPMENT_SIGNALS: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  lift: {
    height: 'Height of the carriage floor above the lift\'s position, metres',
    loads: 'Loads on the carriage',
    down: '1 while failed, else 0',
  },
  'storage-aisle': {
    'lift<i>.height': 'Height of lift i\'s carriage in the aisle\'s frame, metres',
    'lift<i>.down': '1 while lift i is failed, else 0',
    'shuttle<i>.x': 'Position of level i\'s shuttle along the aisle, metres',
    down: '1 while the aisle is failed, else 0',
    'shuttle<i>.reach': 'Reach of level i\'s shuttle arms across the aisle, metres: + to the right of the aisle (local +z), − to the left, 0 when in',
    'shuttle<i>.extension': 'The reach as a share of the furthest the arms go, 0 to 1',
    'shuttle<i>.handling': '1 while the arms move a load, else 0',
    'shuttle<i>.estimate': '1 while the reach is an estimate, 0 while it follows a motion the engine times',
  },
  dock: {
    truck: '0 with no truck, 1 with the truck at the door, between while it docks or pulls away',
    docked: '1 while a truck is at the door, else 0',
    yard: 'Trucks waiting in the yard',
    loads: 'Loads at the dock',
    down: '1 while failed, else 0',
    door: 'How far the door is open, 0 (shut) to 1 (open). An estimate: the engine does not time the door',
    leveller: '1 while the leveller is out on the trailer floor (a truck is docked), else 0',
    phase: '0 no truck, 1 a truck backing up, 2 a truck at the door, 3 a truck pulling away',
    estimate: '1: the door is an estimate',
  },
  palletizer: {
    placing: '0 to 1 through the placing of the current case; 0 between cases',
    stack: 'Cases on the pallet being built',
    down: '1 while failed, else 0',
  },
  station: {
    occupancy: 'Loads at the station',
    open: '1 while open, else 0',
    down: '1 while failed, else 0',
  },
  workstation: {
    picking: '1 while a pick is under way, else 0',
    holding: '1 while it holds a source load between picks, else 0',
    sources: 'Source loads at the source port',
    orders: 'Order loads at the order port',
    down: '1 while failed, else 0',
    pickPhase: '0 idle, 1 reach, 2 grip, 3 lift, 4 place: the part of one unit\'s pick. An estimate',
    pickProgress: 'Share of the current phase gone, 0 to 1; 0 while idle. An estimate',
    pickCycle: 'Share of the current unit\'s pick gone, 0 to 1 through reach, grip, lift and place; 0 while idle. An estimate',
    pickUnit: 'The unit being picked, from 0; 0 while idle',
    pickUnits: 'Units in the pick under way; 0 while idle',
    estimate: '1: the phases are an estimate',
  },
  sorter: {
    fill: 'Share of carriers loaded, 0 to 1',
    travel: 'Distance of carrier 0 along the loop, metres',
    down: '1 while failed, else 0',
    'carrier<i>.discharge': 'Carrier i\'s discharge motion, −1 to 1: + to the right of travel, − to the left, 0 at rest. An estimate',
    'carrier<i>.tilt': 'Tray i\'s tilt, degrees (discharge × 30), 0 for a cross-belt. An estimate',
    estimate: '1: discharge and tilt are estimates',
  },
  fleet: {
    'vehicle<i>.x': 'Vehicle i\'s position, metres (also .y and .z)',
    'vehicle<i>.yaw': 'Vehicle i\'s heading, degrees',
    'vehicle<i>.loaded': '1 while vehicle i carries a load, else 0',
    'vehicle<i>.down': '1 while vehicle i is failed, else 0',
    'vehicle<i>.fork': 'Height of vehicle i\'s fork tops (forklift) or load deck (AMR, AGV) above its floor position, metres',
    'vehicle<i>.forkPhase': '0 still (driving or standing), 1 going to the pick or put level, 2 at it, 3 coming back to the carrying height',
    'vehicle<i>.handling': 'Share of the loading or unloading time gone, 0 to 1; 0 while not handling',
    'vehicle<i>.estimate': '1 while the fork height is an estimate (loading or unloading), else 0',
  },
  'stacker-crane': {
    x: 'Position of the carriage along the aisle, metres',
    height: 'Height of the carriage, metres',
    down: '1 while failed, else 0',
    reach: 'Reach of the forks across the aisle, metres: + to local +z, − to −z, 0 when in. An estimate',
    extension: 'The reach as a share of the furthest the forks go, 0 to 1. An estimate',
    handling: '1 during a pick or a set-down, else 0',
    estimate: '1: the forks\' stroke is an estimate',
  },
});

/**
 * The signals that can be estimates, by kind of equipment as in
 * `RIG_EQUIPMENT_SIGNALS`, each with the flag signal that says when: the
 * value is an estimate while the flag is 1. An estimate is shaped from a phase
 * the engine times (a handling time, a manoeuvre), not a motion the engine
 * computes. Every other signal is the engine's own figure.
 */
export const RIG_ESTIMATED_SIGNALS: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  'storage-aisle': { 'shuttle<i>.reach': 'shuttle<i>.estimate', 'shuttle<i>.extension': 'shuttle<i>.estimate' },
  dock: { door: 'estimate' },
  workstation: { pickPhase: 'estimate', pickProgress: 'estimate', pickCycle: 'estimate', pickUnit: 'estimate' },
  sorter: { 'carrier<i>.discharge': 'estimate', 'carrier<i>.tilt': 'estimate' },
  fleet: { 'vehicle<i>.fork': 'vehicle<i>.estimate', 'vehicle<i>.forkPhase': 'vehicle<i>.estimate' },
  'stacker-crane': { reach: 'estimate', extension: 'estimate' },
});

/** The kind of a pose record as `RIG_EQUIPMENT_SIGNALS` names it. */
const POSE_KINDS: Readonly<Record<string, string>> = { fleet: 'fleet', forklift: 'fleet', amr: 'fleet', agv: 'fleet', dock: 'dock', sorter: 'sorter', storage: 'storage-aisle', stacker: 'stacker-crane', workstation: 'workstation' };

const FORK_PHASES = { still: 0, toLevel: 1, atLevel: 2, back: 3 } as const;
const DOCK_PHASES = { empty: 0, arriving: 1, docked: 2, leaving: 3 } as const;
const PICK_PHASES = { idle: 0, reach: 1, grip: 2, lift: 3, place: 4 } as const;
/** Where each pick phase starts and ends in one unit's time (as `WorkstationPose` splits it). */
const PICK_SPANS = { idle: [0, 0], reach: [0, 0.35], grip: [0.35, 0.5], lift: [0.5, 0.65], place: [0.65, 1] } as const;

/** Signals from an equipment pose, with the names that are estimates now. */
export interface PoseSignals {
  /** The signals by name, without the node's id in front. */
  signals: Record<string, number>;
  /** The names in `signals` whose values are estimates now (see `RIG_ESTIMATED_SIGNALS`). */
  estimated: string[];
}

function vehicleInto(out: Record<string, number>, v: VehiclePose, at: string): void {
  out[`${at}fork`] = v.forkHeight;
  out[`${at}forkPhase`] = FORK_PHASES[v.forkPhase];
  out[`${at}handling`] = v.progress;
  out[`${at}estimate`] = flag(v.estimate);
}

function handlerInto(out: Record<string, number>, h: LoadHandlerPose, at: string): void {
  out[`${at}reach`] = h.reach;
  out[`${at}extension`] = h.extension;
  out[`${at}handling`] = flag(h.load !== null);
  out[`${at}estimate`] = flag(h.estimate);
}

function poseInto(out: Record<string, number>, pose: EquipmentPose): void {
  switch (pose.kind) {
    case 'fleet':
      pose.vehicles.forEach((v, i) => vehicleInto(out, v, `vehicle${i}.`));
      break;
    case 'forklift':
    case 'amr':
    case 'agv':
      vehicleInto(out, pose, '');
      break;
    case 'dock':
      out.door = pose.doorOpen;
      out.leveller = flag(pose.leveller);
      out.phase = DOCK_PHASES[pose.phase];
      out.estimate = 1;
      break;
    case 'sorter':
      pose.discharge.forEach((d, i) => {
        out[`carrier${i}.discharge`] = d;
        // The pose gives radians; a rig turns in degrees.
        out[`carrier${i}.tilt`] = pose.tilt[i]! * DEG;
      });
      out.estimate = 1;
      break;
    case 'storage':
      pose.shuttles.forEach((sh) => handlerInto(out, sh.handler, `shuttle${sh.level}.`));
      break;
    case 'stacker':
      handlerInto(out, pose.handler, '');
      break;
    case 'workstation': {
      const [a, b] = PICK_SPANS[pose.phase];
      out.pickPhase = PICK_PHASES[pose.phase];
      out.pickProgress = pose.progress;
      out.pickCycle = a + (b - a) * pose.progress;
      out.pickUnit = pose.unit;
      out.pickUnits = pose.units;
      out.estimate = flag(pose.estimate);
      break;
    }
  }
}

/** The names in `signals` that are estimates now, for equipment of `kind`. */
function estimatedOf(kind: string | undefined, signals: Record<string, number>): string[] {
  const rules = kind ? RIG_ESTIMATED_SIGNALS[kind] : undefined;
  if (!rules) return [];
  const names: string[] = [];
  for (const name of Object.keys(signals)) {
    const i = /\d+/.exec(name)?.[0];
    const by = rules[i === undefined ? name : name.replace(i, '<i>')];
    if (by !== undefined && signals[i === undefined ? by : by.replace('<i>', i)] === 1) names.push(name);
  }
  return names;
}

/**
 * The signals of an equipment pose (`equipmentPose(sim, id)` of the core), as
 * numbers a driver can read: fork height and phase, a dock's door and
 * leveller, a sorter's discharge and tilt, load-arm reach, a workstation's
 * picking cycle. Names and units are in `RIG_EQUIPMENT_SIGNALS`; a tilt is in
 * degrees here (the pose has radians) and a phase is a number. One vehicle's
 * pose gives `fork`, `forkPhase`, `handling` and `estimate` with no
 * `vehicle<i>.` in front.
 *
 * `estimated` lists the names whose values are estimates now, as the pose
 * record says. Null gives nothing.
 */
export function poseSignals(pose: EquipmentPose | null): PoseSignals {
  const signals: Record<string, number> = {};
  if (!pose) return { signals, estimated: [] };
  poseInto(signals, pose);
  if (pose.kind !== 'forklift' && pose.kind !== 'amr' && pose.kind !== 'agv') return { signals, estimated: estimatedOf(POSE_KINDS[pose.kind], signals) };
  return { signals, estimated: signals.estimate === 1 ? ['fork', 'forkPhase'] : [] };
}

/** The pose of a piece of equipment that has one, through the simulation it belongs to. */
function poseOf(node: unknown): EquipmentPose | null {
  if (!(node instanceof Fleet || node instanceof TruckDock || node instanceof LoopSorter || node instanceof StorageAisle || node instanceof Workstation || isStacker(node))) return null;
  const { sim, id } = node as { sim?: Simulation; id: string };
  // Equipment built outside a simulation, or under an id the simulation does not know, has no pose to read.
  if (!sim || typeof sim.hasId !== 'function' || !sim.hasId(id)) return null;
  return equipmentPose(sim, id);
}

const isStacker = (node: unknown): node is { id: string; carriage(now: number): { x: number; y: number }; down?: unknown } =>
  !!node && typeof node === 'object' && typeof (node as { carriage?: unknown }).carriage === 'function' && (node as { energyKind?: unknown }).energyKind === 'stacker';

const flag = (v: unknown) => (v ? 1 : 0);
const DEG = 180 / Math.PI;

/**
 * The signals of one piece of equipment at simulation time `time`: plain
 * numbers by name (see `RIG_EQUIPMENT_SIGNALS`). Equipment it does not know
 * gives an empty object. Read it when the simulation is at `time`: the
 * signals of the moving parts (forks, doors, trays, load arms, the picking
 * cycle) come from `equipmentPose`, which reads the simulation's own time.
 * Some of those are estimates: see `RIG_ESTIMATED_SIGNALS` and `estimatedSignals`.
 */
export function equipmentSignals(node: unknown, time: number): Record<string, number> {
  const out: Record<string, number> = {};
  if (node instanceof VerticalLift) {
    out.height = node.carriageY(time) - node.frame.origin.y;
    out.loads = node.onCarriage.length;
    out.down = flag(node.down);
  } else if (node instanceof StorageAisle) {
    node.liftStates().forEach((l, i) => {
      out[`lift${i}.height`] = l.y;
      out[`lift${i}.down`] = flag(l.down);
    });
    node.shuttlePositions().forEach((x, i) => {
      out[`shuttle${i}.x`] = x;
    });
    out.down = flag(node.down);
  } else if (node instanceof TruckDock) {
    out.truck = node.truckPosition;
    out.docked = flag(node.docked);
    out.yard = node.yard;
    out.loads = node.loads.length;
    out.down = flag(node.down);
  } else if (node instanceof Palletizer) {
    const p = node.placement;
    out.placing = p && p.duration > 0 ? Math.min(1, Math.max(0, (time - p.since) / p.duration)) : 0;
    out.stack = node.stack.length;
    out.down = flag(node.down);
  } else if (node instanceof Station) {
    out.occupancy = node.occupancy;
    out.open = flag(node.open);
    out.down = flag(node.down);
  } else if (node instanceof Workstation) {
    out.picking = flag(node.picking);
    out.holding = flag(node.holding);
    out.sources = node.sourcePort.loads.length;
    out.orders = node.orderPort.loads.length;
    out.down = flag(node.down);
  } else if (node instanceof LoopSorter) {
    out.fill = node.fill;
    out.travel = node.carrierAt(0);
    out.down = flag(node.down);
  } else if (node instanceof Fleet) {
    node.vehicles.forEach((v, i) => {
      out[`vehicle${i}.x`] = v.pos.x;
      out[`vehicle${i}.y`] = v.pos.y;
      out[`vehicle${i}.z`] = v.pos.z;
      out[`vehicle${i}.yaw`] = v.yaw * DEG;
      out[`vehicle${i}.loaded`] = flag(v.load);
      out[`vehicle${i}.down`] = flag(v.down);
    });
  } else if (isStacker(node)) {
    // A stacker crane (openflow3d/equipment-extra), told by its shape so that entry is not loaded here.
    const c = node.carriage(time);
    out.x = c.x;
    out.height = c.y;
    out.down = flag(node.down);
  }
  const pose = poseOf(node);
  if (pose) poseInto(out, pose);
  return out;
}

/** The kind of a piece of equipment as `RIG_EQUIPMENT_SIGNALS` names it, for the kinds with estimates. */
function kindOf(node: unknown): string | undefined {
  if (node instanceof Fleet) return 'fleet';
  if (node instanceof TruckDock) return 'dock';
  if (node instanceof LoopSorter) return 'sorter';
  if (node instanceof StorageAisle) return 'storage-aisle';
  if (node instanceof Workstation) return 'workstation';
  return isStacker(node) ? 'stacker-crane' : undefined;
}

/** Each piece of equipment of a simulation once: a workstation through its ports, under its own id. */
function equipmentOf(sim: { readonly nodes: Iterable<{ readonly id: string }> }): { id: string }[] {
  const out: { id: string }[] = [];
  const stations = new Set<Workstation>();
  for (const node of sim.nodes) {
    // A workstation is not a node itself: its ports are.
    const of = node instanceof WorkstationPort ? node.station : node;
    if (of instanceof Workstation) {
      if (stations.has(of)) continue;
      stations.add(of);
    }
    out.push(of as { id: string });
  }
  return out;
}

/**
 * Every signal of a simulation, now: `time` (seconds), and each node's
 * signals as `<node id>.<name>` (a workstation's under the workstation's id,
 * found through its ports). Pass the result to `evaluateRig` as
 * `signals`. It reads the simulation and changes nothing.
 */
export function simulationSignals(sim: { readonly time: number; readonly nodes: Iterable<{ readonly id: string }> }): Record<string, number> {
  const out: Record<string, number> = { time: sim.time };
  for (const of of equipmentOf(sim)) {
    const own = equipmentSignals(of, sim.time);
    for (const k of Object.keys(own)) out[`${of.id}.${k}`] = own[k]!;
  }
  return out;
}

/**
 * The names in `simulationSignals(sim)` whose values are estimates now: a
 * fork height while a vehicle loads or unloads, a dock's door, a sorter's
 * discharge and tilt, a stacker crane's forks, a workstation's picking phases
 * (`RIG_ESTIMATED_SIGNALS`). An estimate is shaped from a phase the engine
 * times; every name not listed is the engine's own figure. The same is in the
 * signals themselves as the `estimate` flags.
 */
export function estimatedSignals(sim: { readonly time: number; readonly nodes: Iterable<{ readonly id: string }> }): string[] {
  const out: string[] = [];
  for (const of of equipmentOf(sim)) {
    const kind = kindOf(of);
    if (!kind) continue;
    for (const name of estimatedOf(kind, equipmentSignals(of, sim.time))) out.push(`${of.id}.${name}`);
  }
  return out;
}
