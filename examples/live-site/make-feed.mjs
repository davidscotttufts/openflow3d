// Makes the example warehouse event feed (forklift-dock-feed.jsonl): four
// hours of the invented forklift site of examples/operations/forklift-dock.json,
// simulated with its own seed, and told the way an invented yard system, a
// warehouse system and a labour system would: trucks that come, go to a door,
// are unloaded and leave (or never come), forklift moves and the people who
// drive them, pallets put away, and shifts. Every name, code and time is
// invented; the site's own field names and codes are in forklift-dock-map.json.
// A few faults of delivery are put in on purpose: a duplicate, two events
// swapped, a truck nobody booked and a payload that is not JSON.
// Deterministic: run it again and the file is the same.
//
//   npm run build && node examples/live-site/make-feed.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runOperations } from '../../dist/operations/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const ops = join(here, '../operations');
const scenario = JSON.parse(readFileSync(join(ops, 'forklift-dock.json'), 'utf8'));
const operations = JSON.parse(readFileSync(join(ops, 'forklift-dock-operations.json'), 'utf8'));
const END = 14400;
const { built } = runOperations(scenario, operations, { activities: true, duration: END, seed: 7 });

const T0 = Date.parse('2026-03-02T06:00:00Z'); // an invented shift start: simulated time 0
const stamp = (t) => new Date(T0 + Math.round(t) * 1000).toISOString().replace('.000Z', 'Z');
const DOOR = { 'door-1': 'D01', 'door-2': 'D02' };
const PLACE = { 'to-reserve': 'RSV', 'to-overflow': 'OVF' };
const unit = (actor) => `FL-${Number(actor.split('/')[2]) + 1}`;
const operator = (actor) => `P-${101 + Number(actor.split('/')[2])}`;

/** Events in the site's own form, each with its time, before sequence numbers are given. */
const events = [];
const add = (t, system, e) => events.push({ t, system, e: { ...e, Timestamp: stamp(t) } });

const unloads = built.activities.rows().filter((r) => r.work === 'unload' && r.end !== undefined);
for (const v of built.yards[0].visits) {
  const booking = operations.yards[0].appointments.find((a) => a.id === v.id);
  if (v.noShow) {
    add(booking.at, 'yard', { EventCode: 'CXL', TrailerNo: v.id });
    continue;
  }
  if (v.arrived === undefined || v.arrived > END) continue;
  add(v.arrived, 'yard', { EventCode: 'ARR', TrailerNo: v.id });
  if (v.docked === undefined || v.docked > END) continue;
  add(v.docked, 'yard', { EventCode: 'DCK', TrailerNo: v.id, DoorCode: DOOR[v.door] });
  // Pallets off, every sixth and the last, as a dock scanner would count them.
  const off = unloads.filter((r) => r.actor === v.door && r.start >= v.docked - 1e-6 && r.end <= (v.left ?? END) + 1e-6 && r.end <= END);
  off.forEach((r, i) => {
    if ((i + 1) % 6 === 0 || i === off.length - 1) add(r.end, 'yard', { EventCode: 'PRG', TrailerNo: v.id, PalletsOff: i + 1 });
  });
  if (v.left !== undefined && v.left <= END) add(v.left, 'yard', { EventCode: 'DEP', TrailerNo: v.id });
}
let task = 0;
for (const r of built.activities.rows()) {
  if (r.start > END) continue;
  if (r.kind === 'move' && r.actor.startsWith('forklifts/')) {
    const id = `M${String(++task).padStart(5, '0')}`;
    add(r.start, 'wms', { EventCode: 'TST', TaskId: id, TruckUnit: unit(r.actor), Work: 'put away', ToLoc: PLACE[r.to] });
    if (r.end !== undefined && r.end <= END && !r.dropped) {
      add(r.end, 'wms', { EventCode: 'TFN', TaskId: id, TruckUnit: unit(r.actor), ToLoc: PLACE[r.to] });
      add(r.end, 'wms', { EventCode: 'MOV', Item: 'PALLET-IN', Qty: 1, ToLoc: PLACE[r.to] });
    }
  } else if (r.kind === 'task' && r.actor.startsWith('floor/')) {
    const id = `D${String(++task).padStart(5, '0')}`;
    add(r.start, 'labour', { EventCode: 'TST', TaskId: id, Operator: operator(r.actor), Work: 'drive' });
    if (r.end !== undefined && r.end <= END) add(r.end, 'labour', { EventCode: 'TFN', TaskId: id, Operator: operator(r.actor) });
  }
}
for (let p = 0; p < 3; p++) {
  add(0, 'labour', { EventCode: 'SON', Operator: `P-${101 + p}` });
  add(END, 'labour', { EventCode: 'SOF', Operator: `P-${101 + p}` });
}

// In time order; at the same time, in the order made. Then numbered per system.
events.sort((a, b) => a.t - b.t);
const seq = {};
const SYSTEM = { yard: 'YARD-SYS', wms: 'WMS-1', labour: 'LABOUR-1' };
/** @type {{ at: number, topic: string, payload: unknown }[]} */
const out = events.map(({ t, system, e }) => {
  const n = (seq[system] = (seq[system] ?? -1) + 1);
  return { at: Math.round(t * 100) / 100, topic: `site/${system}`, payload: { System: SYSTEM[system], SeqNo: n, ...e } };
});

// Faults of delivery, on purpose.
const dup = out.findIndex((r) => r.payload.EventCode === 'DCK');
out.splice(dup + 3, 0, { ...out[dup], at: out[dup + 2].at });
const w = out.findIndex((r, i) => i > 200 && r.topic === 'site/wms' && out[i + 1]?.topic === 'site/wms' && out[i + 1].at === r.at);
[out[w], out[w + 1]] = [out[w + 1], out[w]];
const u = out.findIndex((r) => r.at > 3000);
out.splice(u, 0, { at: out[u].at, topic: 'site/yard', payload: { System: 'YARD-SYS', SeqNo: 999999, EventCode: 'ARR', TrailerNo: 'X99', Timestamp: stamp(out[u].at) } });
const j = out.findIndex((r) => r.at > 6000);
out.splice(j, 0, { at: out[j].at, topic: 'site/wms', payload: '{"System": "WMS-1", "SeqNo": ' });

const head = '# Example warehouse event feed for examples/operations/forklift-dock.json (an invented site, invented systems and codes). Made by make-feed.mjs.\n';
writeFileSync(join(here, 'forklift-dock-feed.jsonl'), head + out.map((r) => JSON.stringify(r)).join('\n') + '\n');
console.log(`wrote examples/live-site/forklift-dock-feed.jsonl: ${out.length} payloads over ${END / 3600} hours`);
