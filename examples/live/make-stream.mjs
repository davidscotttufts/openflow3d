// Makes the example controller stream (parcel-hub-stream.jsonl): an invented
// plant, simulated with its own seed, with a conveyor jam and a station fault,
// reported the way a PLC gateway would: photo-eyes, a scanner, diverter
// decisions, conveyor and station states and counters, under the gateway's own
// tag names (parcel-hub-map.json). A few faults of delivery are put in on
// purpose: a duplicate, two messages swapped, an unknown tag and a payload
// that is not JSON. Deterministic: run it again and the file is the same.
//
//   npm run build && node examples/live/make-stream.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Simulation, buildScenario, failures } from '../../dist/core/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const spec = JSON.parse(readFileSync(join(here, 'parcel-hub.json'), 'utf8'));
const sim = new Simulation({ seed: 11 });
buildScenario(sim, { ...spec, seed: 11 });
const f = failures(sim);
const T0 = 1767225600; // 2026-01-01 00:00:00 UTC: an invented shift start
const END = 300;

const eyes = [
  { tag: 'HUB1.CV01.PE1', track: 'induct', at: 7 },
  { tag: 'HUB1.CV02.PE1', track: 'main', at: 5 },
  { tag: 'HUB1.CV02.PE2', track: 'main', at: 9.5 },
  { tag: 'HUB1.CV03.PE1', track: 'spur', at: 3 },
  { tag: 'HUB1.CV04.PE1', track: 'main2', at: 2 },
];
const conveyors = [
  { tag: 'HUB1.CV01.STATE', track: 'induct' },
  { tag: 'HUB1.CV02.STATE', track: 'main' },
  { tag: 'HUB1.CV03.STATE', track: 'spur' },
  { tag: 'HUB1.CV04.STATE', track: 'main2' },
];
const DEST_CODE = { pack: 'PK', ship: 'SH' };
const EXIT_CODE = { spur: 1, main2: 2 };

/** @type {{ at: number, topic: string, payload: unknown }[]} */
const out = [];
const seq = { 'plc-a': 0, 'plc-b': 0 };
const send = (source, body) => {
  const t = Math.round(sim.time * 100) / 100;
  // About 50 ms from the controller to the broker.
  out.push({ at: Math.round((t + 0.05) * 100) / 100, topic: `hub1/${source}/state`, payload: { source, seq: seq[source]++, t: Math.round((T0 + t) * 100) / 100, ...body } });
};
const plantId = (l) => `P${String(100000 + l.id)}`;
const track = (id) => sim.node(id);
const covers = (tr, at) => tr.loads.find((l) => Math.abs(l.s - at) <= l.length / 2);

// The plant's faults: a jam on main2, then the pack station out of labels.
const faults = [
  { target: 'main2', from: 100, to: 170, tag: 'HUB1.CV04.STATE', kind: 'state', down: 3, up: 1, reason: 'E07' },
  { target: 'pack', from: 220, to: 250, tag: 'HUB1.PK1.STATE', kind: 'station', down: 19, up: 10, reason: 'L2' },
];

const eyeState = new Map();
const lastS = new Map();
const holder = new Map();
let stationState = '';
let stationLoad = '';
for (const c of conveyors) send('plc-a', { kind: 'state', tag: c.tag, state: 1 });
for (let step = 0; sim.time < END - 1e-9; step++) {
  const now = sim.time;
  for (const x of faults) {
    if (Math.abs(now - x.from) < 1e-9) {
      f.set(x.target, true);
      send(x.kind === 'state' ? 'plc-a' : 'plc-b', { kind: x.kind, tag: x.tag, state: x.down, reason: x.reason });
    }
    if (Math.abs(now - x.to) < 1e-9) {
      f.set(x.target, false);
      send(x.kind === 'state' ? 'plc-a' : 'plc-b', { kind: x.kind, tag: x.tag, state: x.up });
    }
  }
  // Counters every 10 s, from 0.
  if (step % 500 === 0) {
    send('plc-b', { kind: 'counter', tag: 'HUB1.CNT.SHIP', value: sim.metrics.count('ship.consumed') });
    send('plc-b', { kind: 'counter', tag: 'HUB1.CNT.PACK', value: sim.metrics.count('packed.consumed') });
  }
  // Photo-eyes, on change.
  for (const e of eyes) {
    const l = covers(track(e.track), e.at);
    if (!!l !== (eyeState.get(e.tag) ?? false)) {
      eyeState.set(e.tag, !!l);
      send('plc-a', l ? { kind: 'occupancy', tag: e.tag, occupied: true, load: plantId(l) } : { kind: 'occupancy', tag: e.tag, occupied: false });
    }
  }
  // The scanner at 3 m on the induct: each load as its middle passes.
  for (const l of track('induct').loads) {
    const was = lastS.get(l.id) ?? -1;
    if (was < 3 && l.s >= 3) send('plc-a', { kind: 'scan', tag: 'HUB1.CV01.SCAN', load: plantId(l), dest: DEST_CODE[l.dest ?? ''] });
    lastS.set(l.id, l.s);
  }
  // Diverter decisions: a load leaving main for spur or main2.
  for (const id of ['spur', 'main2'])
    for (const l of track(id).loads)
      if (holder.get(l.id) !== id) {
        if (holder.get(l.id) === 'main') send('plc-a', { kind: 'decision', tag: 'HUB1.CV02.DIV', load: plantId(l), exit: EXIT_CODE[id] });
        holder.set(l.id, id);
      }
  for (const l of track('main').loads) holder.set(l.id, 'main');
  // The pack station: working (on which load), or starved when empty (faults are sent above).
  const pack = sim.node('pack');
  if (!f.isDown('pack')) {
    const s = pack.occupancy > 0 ? 'working' : 'starved';
    const at = [...sim.loads].find((l) => l.holder === pack);
    const id = at ? plantId(at) : '';
    if (s !== stationState || id !== stationLoad) {
      stationState = s;
      stationLoad = id;
      send('plc-b', s === 'working' && id ? { kind: 'station', tag: 'HUB1.PK1.STATE', state: 11, load: id } : { kind: 'station', tag: 'HUB1.PK1.STATE', state: s === 'working' ? 11 : 12 });
    }
  } else stationState = 'faulted';
  sim.step();
}

// Faults of delivery, on purpose. A message sent twice (at 60 s):
const dup = out.findIndex((r) => r.at >= 60);
out.splice(dup + 1, 0, { ...out[dup], at: out[dup].at });
// Two messages from plc-a swapped in transit (at 150 s): the later one arrives first, so the earlier one is out of order.
const i = out.findIndex((r, k) => r.at >= 150 && r.topic === 'hub1/plc-a/state' && out[k + 1]?.topic === 'hub1/plc-a/state');
const [a, b] = [out[i], out[i + 1]];
out[i] = { ...b, at: a.at };
out[i + 1] = { ...a, at: b.at };
// A tag the mapping does not have (a new photo-eye nobody mapped yet), and a heartbeat that is not JSON.
const at30 = out.findIndex((r) => r.at >= 30);
out.splice(at30, 0, { at: out[at30].at, topic: 'hub1/plc-a/state', payload: { source: 'plc-a', seq: 999999, t: T0 + 30, kind: 'occupancy', tag: 'HUB1.CV09.PE1', occupied: true } });
const at200 = out.findIndex((r) => r.at >= 200);
out.splice(at200, 0, { at: out[at200].at, topic: 'hub1/plc-b/heartbeat', payload: 'PLC-B alive' });

const lines = ['# Example controller stream for examples/live/parcel-hub.json (an invented site). Made by make-stream.mjs.', ...out.map((r) => JSON.stringify(r))];
writeFileSync(join(here, 'parcel-hub-stream.jsonl'), `${lines.join('\n')}\n`);
console.log(`wrote examples/live/parcel-hub-stream.jsonl: ${out.length} records over ${END} s`);
