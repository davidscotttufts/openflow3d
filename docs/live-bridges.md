# Live bridges: Modbus TCP and OPC UA PubSub

`openflow3d/live/node` reads a site's controllers and turns what they report
into the [controller messages](live-conveyor.md#the-messages) that
`LiveConveyor` takes, so a model can be driven (mirror) or checked (shadow)
from real equipment signals: conveyor, palletizer and station states, photo-eyes
and counters. **Experimental (v1.x).**

- **Modbus TCP** (`ModbusPoller`): polls coils, discrete inputs, holding and
  input registers on a timer, over `node:net`, with no dependency. It is
  **read-only**: it can only build requests for function codes 1 to 4.
- **OPC UA PubSub, JSON over MQTT** (`OpcUaPubSubBridge`): reads the
  NetworkMessages and DataSetMessages a publisher sends (OPC UA Part 14, JSON
  message mapping), through the library's own MQTT client (`connectMqtt`).

Both send a message only when a value changes (and, if you ask, a heartbeat
that re-sends every value), each with the bridge's `source`, a sequence number
and a timestamp. It is an entry point of its own because browsers cannot open
TCP connections: nothing in it is in a page script or another entry point, and
it imports no Node module statically (it asks for `node:net` when a poller or
the simulated PLC starts, and says so if there is none).

The other direction, the model playing the plant for control code under test,
is the [plant emulator](emulate.md): it serves the same bridge map's points
and accepts commands.

## Try it without a plant

[examples/live](../examples/live) has the invented parcel hub with a
palletizer cell, a simulated PLC that serves its registers, and bridge maps for
both protocols. The register layout, codes and names are invented.

| File | What it is |
|---|---|
| `parcel-hub-palletizer.json` | The scenario: the parcel hub of [live-conveyor.md](live-conveyor.md), with a palletizer cell on the shipping line (assumed figures) |
| `parcel-hub-map.json` | The controller mapping: tag names to scenario ids (shared with the recorded stream) |
| `parcel-hub-modbus.json` | The bridge map for Modbus TCP: which register or input is which tag, and how to decode it |
| `sim-plc.mjs` | A simulated PLC: the scenario run with its own seed, its states written to registers, with a jam on main2 at 100 s and the palletizer faulted at 220 s |
| `parcel-hub-opcua.json` | The bridge map for OPC UA PubSub: which published field is which tag |
| `parcel-hub-opcua.jsonl` | Recorded OPC UA PubSub JSON messages: both encodings, metadata, a delta frame, a duplicate, a Bad and an Uncertain value, a payload that is not JSON |

```sh
npm run build
node examples/live/sim-plc.mjs --speed 10 &          # 127.0.0.1:5020, ten times real time
node bin/openflow3d.mjs live-bridge --map examples/live/parcel-hub-modbus.json \
  --controller-map examples/live/parcel-hub-map.json \
  --scenario examples/live/parcel-hub-palletizer.json --mode shadow --speed 10 --duration 290
```

prints the alarms as they are raised (main2 faulted in the plant and not in
the model, then the palletizer), and a summary. The recorded OPC UA messages
play the same way without a broker:

```sh
node bin/openflow3d.mjs live-bridge --map examples/live/parcel-hub-opcua.json \
  --controller-map examples/live/parcel-hub-map.json \
  --scenario examples/live/parcel-hub-palletizer.json --replay examples/live/parcel-hub-opcua.jsonl
```

## The bridge map

A bridge map ([schema/bridge-map-v1.json](../schema/bridge-map-v1.json)) is
its own file beside the controller mapping; neither the scenario format nor
the controller mapping changes. Each point says which message it becomes,
what it is about, where its value is read and how to decode it:

```json
{
  "version": 1,
  "source": "plc-a",
  "heartbeat": 10,
  "modbus": { "host": "10.0.0.20", "port": 502, "every": 0.5, "timeout": 1 },
  "points": [
    { "kind": "state", "tag": "HUB1.CV04.STATE", "modbus": { "table": "holding", "address": 3 },
      "reason": { "modbus": { "table": "holding", "address": 4 }, "reasons": { "7": "E07" } } },
    { "kind": "station", "node": "pal", "modbus": { "table": "input", "address": 30 },
      "states": { "1": "idle", "2": "working", "3": "starved", "4": "faulted" } },
    { "kind": "occupancy", "tag": "HUB1.CV04.PE1", "modbus": { "table": "discrete", "address": 4 }, "invert": true },
    { "kind": "counter", "tag": "HUB1.CNT.SHIP", "modbus": { "table": "holding", "address": 40, "type": "uint32", "order": "CDAB" } }
  ]
}
```

| Point field | |
|---|---|
| `kind` | The message it becomes: `state` (a conveyor or machine), `station` (a station or a palletizer cell), `occupancy` (a photo-eye or zone) or `counter`. |
| `tag`, `node` or `counter` | What the message is about: a tag in the [controller mapping](live-conveyor.md#the-mapping-file), a scenario id, or a counter name. |
| `modbus` or `opcua` | Where the value is read (below). |
| `bit` | Pick one bit (0 = least significant) out of a whole-number value, as 0 or 1: a status word with a bit per photo-eye. |
| `scale`, `offset` | The value is `raw × scale + offset`. |
| `invert` | Occupancy: 0 means occupied (a photo-eye whose beam is made when clear). |
| `states` | State and station: value codes to states (`"3": "faulted"`). Without it the code is sent as it is, and the controller mapping's `states` turns it into one. A code in neither is reported, not sent. |
| `reason` | State and station: where the fault code is read (`modbus` or `opcua`), the value that means none (`none`, default 0) and, optionally, codes to text (`reasons`); else the code is sent and the controller mapping's `reasons` can turn it into text. |

`source` is the `source` of every message; give each bridge its own, since
sequence numbers are per source. They start at 0 (`seqStart` to start
higher: a LiveConveyor that saw a higher number from the same source takes a
restart only once the number has fallen by more than 1000).
`validateBridgeMap(map)` lists every problem by point and field;
`ModbusPoller` and `OpcUaPubSubBridge` throw with the same messages.

A Modbus address is a `unit` (slave id, default 1), a `table` (`coil` FC1,
`discrete` FC2, `holding` FC3, `input` FC4), an `address` counted from 0 (the
offset sent in the request, not a "40001" style number) and a `type`: `bit`
for coils and discrete inputs; `uint16` (the default), `int16`, or two
registers as `uint32`, `int32` or `float32`, whose four bytes come in the
`order` given, A the most significant: `ABCD` (the default, high word first),
`CDAB` (low word first, common), `BADC` or `DCBA`.

## Modbus TCP

```ts run
import { Simulation, buildScenario, type ScenarioSpec } from 'openflow3d';
import { LiveConveyor } from 'openflow3d/live';
import { ModbusPoller, SimulatedModbusPlc, type BridgeMap } from 'openflow3d/live/node';

// A belt into a palletizer cell.
const scenario: ScenarioSpec = {
  version: 1,
  nodes: [
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ to: [10, 0.8, 0] }] }, speed: 1, exits: ['pal'] },
    { type: 'palletizer', id: 'pal', position: [10.9, 0.4, 0] },
  ],
};
// A simulated PLC on this machine, standing in for the real one.
const plc = new SimulatedModbusPlc();
await plc.listen();
plc.set('holding', 0, 1); // the belt: 1 running
plc.set('input', 10, 2); //  the cell: 2 working

const map: BridgeMap = {
  version: 1,
  source: 'plc-1',
  modbus: { host: '127.0.0.1', port: plc.port, every: 3600, timeout: 1 },
  points: [
    { kind: 'state', node: 'belt', modbus: { table: 'holding', address: 0 }, states: { '1': 'running', '3': 'faulted' } },
    { kind: 'station', node: 'pal', modbus: { table: 'input', address: 10 }, states: { '2': 'working', '4': 'faulted' }, reason: { modbus: { table: 'input', address: 11 }, reasons: { '5': 'Stretch wrapper fault' } } },
  ],
};
const sim = new Simulation({ seed: 1 });
buildScenario(sim, scenario);
const live = new LiveConveyor(sim, { id: 'live', mode: 'shadow', faultAfter: 5, onAlarm: (a) => console.log(a.text) });
const poller = new ModbusPoller(map, { live });
poller.start(); // polls every `every` seconds; here we poll by hand
await poller.opened();
await poller.poll();

plc.set('input', 10, 4); // the palletizer faults, with code 5
plc.set('input', 11, 5);
await poller.poll();
sim.advanceTo(10);
console.log(live.activeAlarms.map((a) => a.target), poller.stats.requests); // [ 'pal' ] 4
if (live.activeAlarms[0]?.target !== 'pal' || live.equipment.find((e) => e.target === 'pal')?.reason !== 'Stretch wrapper fault') throw new Error('no alarm');
await poller.stop();
await plc.close();
```

`new ModbusPoller(map, { live, onMessage, onStatus, host, port })` feeds a
`LiveConveyor` (`live`), calls `onMessage` with each message, or both; `host`
and `port` override the map's. `start()` connects and polls every `every`
seconds until `stop()`; `poll()` polls once now.

- **Requests.** Points of one unit and table are read together: neighbouring
  addresses in one request, across at most `gap` unused addresses (default
  0, since some PLCs refuse an address they do not have), up to
  `maxRegisters` registers (at most 125, the protocol's limit) or `maxBits`
  coils or inputs (at most 2000). `poller.requests` lists them.
- **One request at a time.** A reply is matched to its request by transaction
  id, unit and function code, and its byte count is checked. A reply that
  arrives after its request timed out (`timeout`, default 1 s) has an old
  transaction id and is dropped (`stats.stale`). After `timeoutsBeforeReconnect`
  timeouts in a row (default 3) the connection is closed and opened again.
- **Frames in pieces.** Bytes are kept until a frame is whole. A frame that
  breaks the protocol (protocol id not 0, a length under 2 or over the
  260-byte frame, a reply that does not answer the request) cannot be
  resynchronised: it is counted (`stats.malformed`) and the connection is
  opened again.
- **Exceptions.** An exception reply (an address the PLC does not have, a busy
  server, a gateway with no answer from its device) is counted and kept in
  `problems` with its code in words; the points in that request get no new
  value that poll, and other requests go ahead. A state or station whose
  reason register could not be read is not sent that poll either, so a fault
  is never sent without its reason for one poll.
- **Reconnects.** A connection that drops or cannot be made is tried again
  after `retry.min` seconds (default 0.5), doubling to `retry.max` (default 30)
  while it keeps failing. Once open, every value is sent again whether or not
  it changed, since the receiver may have missed changes in between.
- **Slow PLCs.** A poll that is due while the last one is still running is
  skipped (`stats.overruns`), never queued.
- **Change only.** A point's message is sent when it differs from the last one
  sent for it; `heartbeat` (seconds, default off) re-sends every value, so a
  receiver can tell a quiet line from a dead link (`LiveConveyor` stops
  comparing a source not heard from for `staleAfter` seconds).

`SimulatedModbusPlc` is the test double used above and by
`examples/live/sim-plc.mjs`: registers and inputs you set from code, and
faults you switch on (`faults`: an exception for a table or range, a `delay`,
replies `split` into pieces, `garbage`, a `wrongTid`, `drop` the connection,
`silent`). It answers only the four read functions (anything else gets
exception 1), listens on 127.0.0.1 by default and is not meant to be reachable
from a network.

## OPC UA PubSub over MQTT

A publisher sends NetworkMessages (`"MessageType": "ua-data"`) holding
DataSetMessages, each from one dataset writer, with a Payload of named
fields. The bridge reads:

- a NetworkMessage with `Messages`, a lone DataSetMessage, or a list of them,
  as an object, JSON text or bytes;
- field values in the **reversible** form, a Variant (`{ "Type": 6, "Body": 3 }`,
  or `{ "UaType": 6, "Value": 3 }`), in the **non-reversible** form, plain
  JSON (`3`), and either wrapped in a DataValue (`{ "Value": ..., "StatusCode"
  or "Status": ..., "SourceTimestamp": ... }`, or in the 1.05 form with the
  Variant's `UaType` and `Value` beside them). Int64 values written as text are
  read as numbers up to 15 digits (beyond that a number may not be exact, and
  the value is reported). Arrays, structures and values nested deeper than a
  DataValue holding a Variant are not read (reported);
- status codes as numbers or `{ "Code", "Symbol" }`: a **Bad** value is not
  sent (it is not known; `stats.bad`), an **Uncertain** one is (`stats.uncertain`);
  a DataSetMessage whose own status is Bad is not used;
- timestamps: a field's `SourceTimestamp`, else the DataSetMessage's
  `Timestamp`, else the bridge's clock, become the message's `t`;
- key frames (every field) and **delta frames** (only changed fields: the
  others keep their last value), keep-alives, and `ua-metadata` messages
  (DataSetMetaData), whose fields can carry the node id they publish in a
  `NodeId` property. A DataSetMessage written with another `MetaDataVersion`
  than the metadata heard for its writer is reported (`stats.metaDataMismatch`);
- `SequenceNumber` per publisher and writer: a repeat is a duplicate and a
  lower one late, both dropped, unless the publisher restarted: the number
  fell by more than 1000, or the message's `Timestamp` is newer than that of
  the last one taken (a late message is older), or, when there are no
  timestamps to compare, it is back at 0 or 1.

A point's `opcua` matches on what it gives: `publisher` (the PublisherId, as
text), `writerGroup` (WriterGroupName), `dataSetWriter` (the DataSetWriterId,
or the DataSetWriterName as text) and `field` (the name in the Payload), or
instead of `field` a `nodeId`: a field of that name, or one whose metadata
carries it.

```ts run
import { OpcUaPubSubBridge } from 'openflow3d/live/node';

// (BridgeMap is imported in the example above.)
const pubsubMap: BridgeMap = {
  version: 1,
  source: 'plc-2',
  points: [{ kind: 'state', node: 'belt', opcua: { publisher: 'line-1', dataSetWriter: 10, field: 'Belt_State' }, states: { '1': 'running', '3': 'faulted' } }],
};
const sent: unknown[] = [];
const bridge = new OpcUaPubSubBridge(pubsubMap, { onMessage: (m) => sent.push(m) });
bridge.feed({
  MessageId: '1',
  MessageType: 'ua-data',
  PublisherId: 'line-1',
  Messages: [{ DataSetWriterId: 10, SequenceNumber: 7, Timestamp: '2026-01-01T06:00:00Z', Payload: { Belt_State: { Type: 6, Body: 3 } } }],
});
console.log(sent); // [ { source: 'plc-2', seq: 0, t: 1767247200, kind: 'state', node: 'belt', state: 'faulted' } ]
if ((sent[0] as { state?: string })?.state !== 'faulted') throw new Error('not read');
```

To subscribe, `bridge.connect()` uses the map's `opcua.url` and `topics` (or
`url`, `topics` and any `connectMqtt` option, such as `username`). It goes
through `connectMqtt`, so the broker needs a WebSocket listener; Node 22 and
newer have a WebSocket client built in (in Node 20 pass one as `WebSocket`).
Or give `bridge.handler()` to your own `connectMqtt`, or `bridge.feed(payload)`
from any MQTT client.

**OPC UA client/server.** The bridge does not speak the OPC UA binary
client/server protocol (sessions, subscriptions, security channels). A site
whose controllers offer only an OPC UA server uses a gateway, on the plant
network, that reads the server and publishes the values as OPC UA PubSub JSON
or plain MQTT messages: many OPC UA servers, edge gateways and integration
platforms can do that. A gateway that publishes plain JSON can publish the
[controller messages](live-conveyor.md#the-messages) themselves, which
`LiveConveyor` takes with no bridge at all.

## The command line

```text
openflow3d live-bridge --map bridge.json [--scenario s.json [--controller-map tags.json] [--mode shadow|mirror] [--seed n]]
                       [--duration s] [--speed x] [-o messages.jsonl] [--modbus host:port] [--mqtt ws://broker] [--replay pubsub.jsonl] [--json]
```

It runs a Modbus poller for the map's Modbus points and subscribes to the
broker for its OPC UA points. With `--scenario`, the messages go to a
`LiveConveyor` (`shadow` by default: the alarms are printed as they are
raised; `mirror`: the model follows the plant), and a summary follows: the
bridge's counts, what the model did with the messages, the equipment as the
plant reports it, and the alarms. `-o` writes the messages as a recording that
`examples/live/replay.mjs --stream` replays; without `--scenario` or `-o`
they are printed, one JSON line each. `--duration` stops after that many
seconds (else Ctrl-C). `--speed` runs the model that much faster than the clock,
for a simulated PLC run faster too. `--modbus` and `--mqtt` override where to
connect. `--replay` plays a recording of OPC UA PubSub payloads (`{ "at",
"topic", "payload" }` lines) instead of a broker, offline and with the same
result each time.

## Limits

| Limit | Value |
|---|---|
| Points in a bridge map | 10,000 |
| Registers per Modbus request (FC3, FC4) | 125 (`maxRegisters`, the protocol's limit) |
| Coils or inputs per request (FC1, FC2) | 2,000 (`maxBits`, the protocol's limit) |
| Bytes in a Modbus TCP frame | 260 (a longer declared length closes the connection) |
| Requests in flight | 1 |
| Poll interval, reply timeout | 0.01 to 3600 s, 0.01 to 60 s |
| JSON text or bytes per PubSub payload | 1,048,576 |
| DataSetMessages per NetworkMessage | 1,000 |
| Fields per DataSetMessage | 10,000 |
| Characters in a field name, publisher, writer group or writer name | 200 |
| Publisher and writer pairs followed (sequence numbers, metadata) | 1,000 |
| Problems kept (`problems`) | the newest 100 |

These are in `BRIDGE_LIMITS`. The messages the bridges make are checked with
`checkControllerMessage` before they are sent, and `LiveConveyor`'s own limits
([live-conveyor.md](live-conveyor.md#what-it-accepts-and-what-it-does-with-bad-input))
apply as usual. See also [SECURITY.md](../SECURITY.md).

## What it does not do

- **It never writes to a PLC.** Only function codes 1 to 4 are ever sent;
  `modbusReadRequest` throws for any other. Nothing in the bridges can set a
  coil or a register. (The test client of the [plant emulator](emulate.md)
  writes, and is meant only for the emulator.)
- No OPC UA client/server (binary or HTTPS), no Modbus RTU or serial lines (a
  serial-to-TCP gateway in front of them works), no MQTT over plain TCP (the
  library's client is MQTT over WebSocket), no TLS of its own for Modbus TCP
  (put a tunnel in front if the link needs one).
- No load ids from registers: occupancy from Modbus says occupied or clear;
  scans and diverter decisions with load ids come from a gateway that sends
  controller messages.
- One source per bridge map: run a bridge per PLC, each with its own `source`.
- In a browser only the OPC UA part can work (over a WebSocket broker), and
  this entry point is not built for pages; there, feed `LiveConveyor` from
  `connectMqtt` directly.
