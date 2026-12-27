// Named signals from a simulation's equipment, for signal drivers. It only
// reads what the engine already offers: nothing in the core is changed, and
// reading changes no result.
import { Fleet, LoopSorter, Palletizer, Station, StorageAisle, TruckDock, VerticalLift, Workstation, WorkstationPort } from '../core/index.js';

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
  },
  dock: {
    truck: '0 with no truck, 1 with the truck at the door, between while it docks or pulls away',
    docked: '1 while a truck is at the door, else 0',
    yard: 'Trucks waiting in the yard',
    loads: 'Loads at the dock',
    down: '1 while failed, else 0',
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
  },
  sorter: {
    fill: 'Share of carriers loaded, 0 to 1',
    travel: 'Distance of carrier 0 along the loop, metres',
    down: '1 while failed, else 0',
  },
  fleet: {
    'vehicle<i>.x': 'Vehicle i\'s position, metres (also .y and .z)',
    'vehicle<i>.yaw': 'Vehicle i\'s heading, degrees',
    'vehicle<i>.loaded': '1 while vehicle i carries a load, else 0',
    'vehicle<i>.down': '1 while vehicle i is failed, else 0',
  },
  'stacker-crane': {
    x: 'Position of the carriage along the aisle, metres',
    height: 'Height of the carriage, metres',
    down: '1 while failed, else 0',
  },
});

const flag = (v: unknown) => (v ? 1 : 0);
const DEG = 180 / Math.PI;

/**
 * The signals of one piece of equipment at simulation time `time`: plain
 * numbers by name (see `RIG_EQUIPMENT_SIGNALS`). Equipment it does not know
 * gives an empty object. Read it when the simulation is at `time`.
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
  } else if (node && typeof node === 'object' && typeof (node as { carriage?: unknown }).carriage === 'function' && (node as { energyKind?: unknown }).energyKind === 'stacker') {
    // A stacker crane (openflow3d/equipment-extra), told by its shape so that entry is not loaded here.
    const c = (node as { carriage(now: number): { x: number; y: number } }).carriage(time);
    out.x = c.x;
    out.height = c.y;
    out.down = flag((node as { down?: unknown }).down);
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
  const stations = new Set<Workstation>();
  for (const node of sim.nodes) {
    // A workstation is not a node itself: its ports are. Its signals go under its own id, once.
    const of = node instanceof WorkstationPort ? node.station : node;
    if (of instanceof Workstation) {
      if (stations.has(of)) continue;
      stations.add(of);
    }
    const own = equipmentSignals(of, sim.time);
    for (const k of Object.keys(own)) out[`${(of as { id: string }).id}.${k}`] = own[k]!;
  }
  return out;
}
