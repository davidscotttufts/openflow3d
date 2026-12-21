// Scenarios with every kind of moving equipment a WorkerTimeline sends, and the
// state of that equipment read through the public API, to compare a
// WorkerTimeline's simulation with a main-thread one.
import type { FlowNode, Simulation } from '../../src/core/index.js';
import { Crew } from '../../src/core/equipment/crew.js';
import { TruckDock } from '../../src/core/equipment/dock.js';
import { Fleet } from '../../src/core/equipment/fleet.js';
import { LoopSorter } from '../../src/core/equipment/sorter.js';
import { Station } from '../../src/core/equipment/station.js';
import { StorageAisle } from '../../src/core/equipment/storage.js';
import { WorkstationPort } from '../../src/core/equipment/workstation.js';
import { BusyTracker } from '../../src/core/metrics.js';
import { pose } from '../../src/core/math.js';

// No Node types in this project's type check: fs comes in untyped.
const { readFileSync } = (await import('node:fs' as string)) as { readFileSync(p: string, e: string): string };
// From the repository root, where the tests run (under jsdom, import.meta.url URLs are rewritten).
const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
const read = (path: string) => JSON.parse(readFileSync(`${cwd}/${path}`, 'utf8'));

/** Fleet (forklifts), eight storage aisles (shuttles and lifts), a tilt-tray sorter, truck docks, palletizers, stations. */
export const fulfilmentSpec = () => read('examples/scenarios/fulfilment-centre.json');

/** A walking crew serving two stations, busier than the cookbook's, and a robot workstation picking. */
export function crewSpec() {
  const s = read('docs/cookbook/crew-stations.json');
  s.nodes.find((n: { id: string }) => n.id === 'in').rate = 300;
  s.nodes.push(
    { type: 'source', id: 'totes', output: 'ws.source', interval: 20, load: { kind: 'tote' } },
    { type: 'source', id: 'orders', output: 'ws.order', interval: 15, load: { kind: 'order' } },
    { type: 'workstation', id: 'ws', position: [4, 0.8, 8], operator: 'robot', pickTime: 6, sourceOutput: 'done', orderOutput: 'done' },
  );
  return s;
}

type Loose = Record<string, unknown>;

/** What each node shows that moves or changes, by node id (the same keys from any run of the scenario). */
export function equipmentState(sim: Simulation): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const nodes = [...sim.nodes];
  const ids = new Set(nodes.map((n) => n.id));
  const t = sim.time;
  for (const node of nodes as (FlowNode & Loose)[]) {
    const s: Loose = {};
    for (const k of ['loads', 'stack']) if (Array.isArray(node[k])) s[k] = (node[k] as unknown[]).length;
    if (typeof node.occupancy === 'number') s.occupancy = node.occupancy;
    if (node.busy instanceof BusyTracker) s.busy = [node.busy.busyTime(t), node.busy.utilisation(t)];
    for (const k of ['open', 'blocked', 'running', 'docked']) if (typeof node[k] === 'boolean') s[k] = node[k];
    if (node instanceof Station) s.utilisation = node.utilisation();
    if (node instanceof Fleet) s.vehicles = node.vehicles.map((v) => [v.pos.x, v.pos.y, v.pos.z, v.yaw, v.state, v.down, v.node, v.load?.id ?? null]);
    if (node instanceof Crew) s.members = node.members.map((m) => [m.pos.x, m.pos.y, m.pos.z, m.yaw, m.state, m.task ? (m.task.from !== undefined && ids.has(m.task.from) ? m.task.from : 'task') : null, m.walked]);
    if (node instanceof LoopSorter) s.carriers = Array.from({ length: node.carrierCount }, (_, i) => node.carrierPose(i, pose()));
    if (node instanceof StorageAisle) s.aisle = [node.shuttlePositions(), node.liftStates(), node.liftStates().map((_, i) => node.liftUtilisation(i)), node.stored];
    if (node instanceof TruckDock) s.truck = node.truckPosition;
    if (node instanceof WorkstationPort && node.role === 'source') s.picking = node.station.picking;
    out[node.id] = s;
  }
  return out;
}
