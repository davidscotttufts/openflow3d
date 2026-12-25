# Live conveyor and PLC states

`openflow3d/live` drives or checks a model's conveyors and machines from what
a site's controllers report: a conveyor running, stopped, faulted or blocked,
photo-eyes and zones, loads scanned, diverter and sorter decisions, station
states and counters. It is the conveyor side of live data; vehicles have
`LiveFleet` ([live.md](live.md)). **Experimental (v1.x).**

It works in two modes:

- **mirror** (the default): the model follows the plant, for the 3D view.
  Equipment goes down and up as reported, loads are put where the sensors see
  them, and loads take the exits the plant reports.
- **shadow**: the model runs on its own, and what the plant reports is
  compared with it. A difference that lasts raises an alarm: a zone with a load
  in the plant and none in the model (or the other way round), a machine
  faulted in one only, or throughput drifting from the forecast.

## Try it without a plant

The repository has an invented site, its gateway's tags and five minutes of
recorded controller data, with a conveyor jam at 100 s and a station fault at
220 s ([examples/live](../examples/live)):

| File | What it is |
|---|---|
| `parcel-hub.json` | The scenario: induct, main line, a diverter to a pack station or on to shipping (invented site, assumed figures) |
| `parcel-hub-map.json` | The mapping: gateway tag names to scenario ids and positions |
| `parcel-hub-stream.jsonl` | The recording: 399 messages from two PLCs. Mirrored, it applies without a conflict; the only messages not applied are four put in on purpose: a duplicate, two swapped (one arrives out of order), an unknown tag and a payload that is not JSON |
| `make-stream.mjs` | Made the recording, from a simulated "plant" with its own seed |
| `replay.mjs` | Replays a recording into a model and prints what came of it |

```sh
npm run build
node examples/live/replay.mjs                  # mirror
node examples/live/replay.mjs --mode shadow    # alarms: the jam, a queue at the spur, the station fault
node examples/live/replay.mjs --scenario s.json --map m.json --stream s.jsonl --mode shadow --every 60
```

`npm run demo` builds `site/live-conveyor.html`, which plays the recording in
the 3D view, in either mode, with the plant's states, the alarms and labels on
the equipment.

## In code

```ts run
import { Simulation, buildScenario, failures, type ScenarioSpec } from 'openflow3d';
import { LiveConveyor, ControllerReplay, parseControllerRecording, type ControllerMap } from 'openflow3d/live';

// A belt with a photo-eye at 4 m, into a sink.
const scenario: ScenarioSpec = {
  version: 1,
  nodes: [
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ to: [10, 0.8, 0] }] }, speed: 1, exits: ['out'] },
    { type: 'sink', id: 'out', position: [10.6, 0.8, 0] },
  ],
};
// The gateway's own tag names, tied to the scenario.
const map: ControllerMap = {
  version: 1,
  tags: {
    'PLC1.B1.STATE': { node: 'belt', states: { '1': 'running', '3': 'faulted' }, reasons: { E07: 'Jam' } },
    'PLC1.B1.PE1': { node: 'belt', at: 4 },
  },
};
const sim = new Simulation({ seed: 1 });
buildScenario(sim, scenario);
const live = new LiveConveyor(sim, { id: 'live', mode: 'mirror', map });

// A recording: when each payload arrived (seconds), and what it was.
const recording = parseControllerRecording(
  [
    { at: 0, payload: { source: 'plc1', seq: 1, t: 0, kind: 'occupancy', tag: 'PLC1.B1.PE1', occupied: true, load: 'T-100' } },
    { at: 2, payload: { source: 'plc1', seq: 2, t: 2, kind: 'state', tag: 'PLC1.B1.STATE', state: 3, reason: 'E07' } },
    { at: 2, payload: { source: 'plc1', seq: 2, t: 2, kind: 'state', tag: 'PLC1.B1.STATE', state: 3, reason: 'E07' } }, // sent twice
    { at: 5, payload: { source: 'plc1', seq: 3, t: 5, kind: 'state', tag: 'PLC1.B1.STATE', state: 1 } },
  ]
    .map((r) => JSON.stringify(r))
    .join('\n'),
);
new ControllerReplay(live, recording);
sim.advanceTo(3);
// T-100 was put at the eye (4 m), rode 2 m, and stands still since the jam.
const s = live.loadOf('T-100')?.s ?? NaN;
console.log(failures(sim).isDown('belt'), live.equipment[0]?.reason, s.toFixed(1)); // true 'Jam' '6.0'
if (!failures(sim).isDown('belt') || Math.abs(s - 6) > 0.05) throw new Error('mirror did not follow');
sim.advanceTo(12);
console.log(live.stats.duplicate, sim.metrics.count('out.consumed')); // 1 1
if (live.stats.duplicate !== 1 || sim.metrics.count('out.consumed') !== 1) throw new Error('unexpected');
```

Live, the same `LiveConveyor` takes messages from any transport:

<!-- ts-prelude
import type { ScenarioSpec, Simulation } from 'openflow3d';
import { LiveConveyor, type ControllerMap } from 'openflow3d/live';
declare const sim: Simulation;
declare const scenario: ScenarioSpec;
declare const map: ControllerMap;
declare const live: LiveConveyor;
-->

```ts
import { connectMqtt } from 'openflow3d';
const conn = connectMqtt('wss://broker.example.com/mqtt', {
  topics: ['hub1/+/state'],
  onMessage: live.handler(), // or (topic, payload) => live.feed(payload)
});
// A WebSocket, a server-sent event, a fetch: live.feed(payloadObjectOrJsonText)
```

To read a PLC's registers over Modbus TCP, or OPC UA PubSub messages, without
a gateway that sends these messages, see [live bridges](live-bridges.md)
(`openflow3d/live/node`, Node only).

`feed` takes a message, a list of them (a batch), or the same as JSON text or
bytes, and returns what happened to each: `applied`, `duplicate`,
`outOfOrder`, `invalid`, `unknown`, `dropped`, `conflict` or `tooLarge`.

In mirror mode the model's loads come from the plant, so build the model
without its sources (`{ ...scenario, nodes: scenario.nodes.filter((n) => n.type !== 'source') }`);
in shadow mode keep them, since the model runs on its own.

## The messages

The format is documented as a JSON Schema,
[schema/controller-states-v1.json](../schema/controller-states-v1.json). Every
message has:

| Field | |
|---|---|
| `source` | The gateway or PLC that sent it. |
| `seq` | A whole number that rises by at least 1 per message from that source. A repeat is a duplicate and is dropped; a lower number is out of order and is dropped, unless its `t` is newer than the last message's (or it is 0 with the same `t`), or it fell by more than 1000: the gateway or bridge restarted its counter. A lower number with an older `t` is a late or replayed message, and out of order. |
| `t` | When it happened, in seconds: Unix time, or another clock that does not go back when the gateway restarts (a restart is recognised by a lower `seq` with a newer `t`). The order comes from `seq`. |
| `kind` | One of the kinds below. |
| `tag`, or `node` | What it is about: a gateway tag looked up in the mapping, or a scenario id directly (a track, a station, or a failure target such as `aisle-1/lift/0`). A counter can name a `counter` instead, and an analog value an `analog` name. |
| `info` | Optional: anything else, at most 32 keys. Kept, not read. |

| `kind` | Fields | Mirror | Shadow |
|---|---|---|---|
| `state` | `state`: `running`, `stopped`, `faulted` or `blocked` (or a code in the tag's `states`); `reason` (text or a code in its `reasons`) | `faulted` takes it down (`failures`, so routing avoids it), with the reason; `stopped` stops a conveyor without taking it down (other equipment is taken down); anything else brings it back | Compared: faulted in one only |
| `occupancy` | `occupied`; `at` (metres) if the tag has none; `load` (the plant's id) | Seen: a load is put at the eye (the one named, else a model load already there or within `snap`, else a new one). Clear: model loads at the eye are moved just clear of it. See "How mirror mode keeps up" | Compared: occupied in one only |
| `scan` | `load`; `at` if the tag has none; `dest` (a scenario id, or a code in the mapping's `destinations`) | The load is put at the scanner, as for a photo-eye, and given its destination | Recorded |
| `decision` | `load`; `exit` (a scenario id, or a code in the tag's `exits`) | A load on the diverter, or on a belt leading to it, takes that exit when it gets there; one that already went another way is moved onto it. On a sorter the exit becomes the load's destination | Recorded |
| `station` | `state`: `idle`, `working`, `starved`, `blocked`, `faulted` or `off`; `reason`; `load` | `faulted` and `off` take it down; anything else brings it back. `working` with a `load` still on a conveyor in the model puts it into the station, or takes it off the conveyor if the model's station is still busy | Compared: faulted or off in one only |
| `counter` | `value`: the running total | Recorded | Compared with a forecast |
| `analog` | `value`: any finite number, signed or scaled (a belt speed, a drive's power, a temperature); `unit` (text, at most 32 characters; else the tag's `unit`) | Recorded | Recorded |

Counters and analog values are kept apart: `live.counters` has each counter's
last running total, `live.analogs` each analog value as last reported
(`{ name, value, unit, since, source, tag }`). An analog value is never checked
as a counter. In TypeScript an analog message is an `AnalogMessage`
(`ControllerMessageKind` keeps the six kinds of 1.0).

### Strict counters

By default a counter takes any finite number, since older bridge maps send
signed or scaled values as counters. `counters: 'strict'` checks them as
counters:

```ts
const live = new LiveConveyor(sim, { id: 'live', map, counters: 'strict' });
```

- A negative or fractional counter value is `invalid`: dropped, counted in
  `<id>.invalid` and kept in `live.problems` with the reason ("send a signed
  value as an analog message").
- A value below the counter's last is a reset (to 0) or a wrap: it is
  applied, counted in `<id>.counterResets` and kept in `live.resets` (the
  newest 100) as `{ t, counter, from, to, reason, source, tag }`. Shadow mode
  carries the increase on from where it was, as it does without the check.

Send signed or scaled values as `analog` messages and turn the check on.

A load id may be text or a number; `7` and `"7"` are the same load. In mirror
mode a load keeps the plant's id in `load.data.id`, and `live.loadOf(id)` finds it.

## How mirror mode keeps up

The model moves loads on its own between reports, and its stations take
their own process times, so its queues drift out of step with the plant's.
Each report puts that right without losing a load:

- **The sensor's position has a tolerance** (`tolerance`, default 0.1 m). A
  load counts as seen if it reaches within that distance of the eye, and as
  clear only if it is more than that inside the eye's edge. Loads nose to tail
  with a small gap (0.6 m long at a 0.65 m pitch) are seen as the gap the
  plant reports, not as a load on the eye.
- **A load is placed where the sensor sees it**: at the sensor if there is
  room, else the nearest free place the sensor still sees. If there is none,
  the loads ahead of it are moved on and those behind moved back, keeping
  their order, the least distance in all and none more than `snap` (default
  1.5 m) or off the track. Only if that fails too is the message a `conflict`.
- **A clear eye moves a load just clear of it**, ahead or behind, whichever
  side its middle is on, moving its neighbours if needed. If nothing can
  move, a load the plant never named is taken out (counted in `removed`); one
  it named is kept, since it exists and the next report puts it in place.
- **Stations**: a `working` report that names a load still on a conveyor in
  the model puts it into the station. If the model's station is still busy
  (its own process time is longer than the plant's), the load is taken off the
  conveyor instead and counted in `removed`: the plant has it in the station.
  A station's process times stay the model's own: mirror mode cannot end one
  early.

## The mapping file

Sites keep their own tag names. A mapping file
([schema/controller-map-v1.json](../schema/controller-map-v1.json)) ties each
to a scenario id and, for sensors, a position:

```json
{
  "version": 1,
  "tags": {
    "HUB1.CV04.STATE": { "node": "main2", "states": { "0": "stopped", "1": "running", "3": "faulted" }, "reasons": { "E07": "Jam at photo-eye PE-41" } },
    "HUB1.CV02.PE1": { "node": "main", "at": 5 },
    "HUB1.CV02.ZONE3": { "node": "main", "at": 7, "zone": 1.2 },
    "HUB1.CV02.DIV": { "node": "main", "exits": { "1": "spur", "2": "main2" } },
    "HUB1.CNT.SHIP": { "counter": "ship.consumed" },
    "HUB1.CV02.SPEED": { "analog": "main.speed", "unit": "m/s" }
  },
  "destinations": { "PK": "pack", "SH": "ship" }
}
```

A tag maps to a `node`, a `counter` or an `analog` value (with an optional
`unit`, used when a message gives none). `at` is metres from the start of the
track (photo-eyes, zones, scanners), and `zone` a zone's length (0, the
default, for a photo-eye). `exits`, `states` and `reasons` turn the gateway's
codes into scenario ids, states and text. `validateControllerMap(map, sim)`
checks it against a model and lists each problem by tag and field (an id not in
the scenario, a position past the end of its track, an exit that is not one of
the node's exits); `new LiveConveyor` throws with the same messages.

## Shadow mode and its alarms

```ts
import { forecast } from 'openflow3d/data';
const live = new LiveConveyor(sim, {
  id: 'live',
  mode: 'shadow',
  map,
  zoneAfter: 30,   // seconds a zone may differ before an alarm (default 30)
  faultAfter: 10,  // seconds equipment may be faulted in one only (default 10)
  forecast: forecast(scenario, {}, { every: 600 }), // for throughput; optional
  onAlarm: (a) => console.log(a.text),
});
```

Each alarm (`LiveAlarm`) has a `kind`: `occupancy` (a zone), `equipment` (a
fault in one only) or `throughput`, and a `side`: `plant-only` or `model-only`,
or `low` or `high` for throughput, with a sentence in `text`.

Zones and faults are compared every `checkEvery` seconds (default 1). An alarm
is raised once a difference has lasted `zoneAfter` or `faultAfter`, counted
from when it began (the plant's report, or the last comparison that agreed),
and gets a `cleared` time when it ends. `live.alarms` keeps the newest 1000,
`live.activeAlarms` those not cleared. Data from a source not heard from for
`staleAfter` seconds (default 30) raises no new alarm: an old report is not a
difference. An alarm it already has stays open while the source is quiet (a
gateway that reports by exception sends nothing more during a jam), and clears
when the plant or the model changes. A `stopped` conveyor is neither faulted nor running, and is not
compared.

Throughput uses `ShadowTwin` ([data.md](data.md)): at the end of each forecast
window, the plant's counters (those the forecast has) are compared with the
forecast, as increases from the first value heard for each (send one at the
start, or give `driftStart`). A counter that falls has been reset (to 0, as
when a PLC restarts): the increase carries on from where it was. A counter persistently below or above its
forecast raises a `throughput` alarm, `low` or `high`; `drift` sets the CUSUM's
`k` and `h`. Low counts move a CUSUM slowly: with a few loads a window, a
stoppage takes several windows to show.

`live.markers()` gives labels for the 3D view
(`view.setMarkers(() => live.markers())`): equipment the plant reports
faulted, stopped or off, and zones with an alarm.

## What it accepts, and what it does with bad input

Nothing a gateway sends is thrown on. A message that is not well formed is
`invalid`; one about a tag, node, exit, state or destination the model and
mapping do not have is `unknown`; in mirror mode, a load that cannot be put
where the plant says (no room, or the load is in a station) is a `conflict`.
Each is counted (`<id>.invalid`, `<id>.unknown`, ... in `sim.metrics`, and
`live.stats`), and the newest 100 are kept in `live.problems` with the reason.
A message is checked in full before anything is changed, and only its own
fields are read (a `__proto__` key is an unknown field).

| Limit | Value |
|---|---|
| JSON text or bytes per payload | 65,536 |
| Messages per batch | 1,000 |
| Characters in an id, tag, source, load id, exit or destination | 200 |
| Characters in a reason | 500 |
| Characters in an analog value's unit | 32 |
| Keys in `info` | 32 |
| Sources at once (`maxSources`) | 64 |
| Plant load ids followed at once (`maxLoads`; the oldest is forgotten) | 10,000 |
| Tags in a mapping | 10,000 |

These are in `CONTROLLER_LIMITS`. `connectMqtt` has its own limits (a packet of
at most 16 MiB; see [live.md](live.md)); a payload over 65,536 characters
arrives but is counted `tooLarge` here. See also [SECURITY.md](../SECURITY.md).

## Recording and replay

A recording is JSON lines, one `{ "at": seconds, "topic": "...", "payload": ... }`
per payload in the order received (`at` never falls; lines starting with `#`
are comments). To record a live feed, write a line per message as it arrives.
`parseControllerRecording(text)` reads one and names the line of any problem.
`new ControllerReplay(live, records, { start, skip })` feeds each record when
the simulation reaches `start + at`, at the step it falls in, so the same
scenario, seed and recording always give the same run, in a view or headless.
`skip` leaves records out, to see what a lost message does.
