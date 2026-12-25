# Live bridges: Modbus TCP and OPC UA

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
- **OPC UA client, binary protocol** (`OpcUaClientBridge`, `opcuaClient`):
  connects to a PLC's or gateway's OPC UA server (`opc.tcp://`), subscribes
  to the nodes the map names, and lists a server's nodes (`opcuaBrowse`). It
  is **read-only**: it browses, reads and subscribes, and has no way to write
  a value or call a method. It uses the optional package
  [node-opcua](https://www.npmjs.com/package/node-opcua) (MIT), which you
  install yourself: see [OPC UA client](#opc-ua-client).

All three send a message only when a value changes (and, if you ask, a heartbeat
that re-sends every value), each with the bridge's `source`, a sequence number
and a timestamp. It is an entry point of its own because browsers cannot open
TCP connections: nothing in it is in a page script or another entry point, and
it imports no Node module statically (it asks for `node:net` when a poller or
the simulated PLC starts, and for node-opcua when an OPC UA client starts, and
says so if there is none).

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
| `sim-opcua-plc.mjs` | The same plant served by an OPC UA server on 127.0.0.1:4841 (needs node-opcua) |
| `parcel-hub-opcua-plc.json` | That server's address space: its variables, their data types and the namespace URI |
| `parcel-hub-opcua-client.json` | The bridge map for the OPC UA client: which server node is which tag |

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

and the same plant over the OPC UA client (after `npm install node-opcua`):

```sh
node examples/live/sim-opcua-plc.mjs --speed 10 &    # opc.tcp://127.0.0.1:4841
node bin/openflow3d.mjs opcua-browse opc.tcp://127.0.0.1:4841 --depth 4
node bin/openflow3d.mjs live-bridge --map examples/live/parcel-hub-opcua-client.json \
  --controller-map examples/live/parcel-hub-map.json \
  --scenario examples/live/parcel-hub-palletizer.json --mode shadow --speed 10 --duration 290
```

### On a soft PLC

The tests and the examples above use simulated PLCs that run in the same
process. [bench/plc](../bench/plc/README.md) is a kit for trying the Modbus
bridge against a real soft PLC on your own machine (OpenPLC Runtime, say): a
small Structured Text program for one conveyor, a bridge map whose addresses
match it, and `bench/plc/run-bench.mjs`, a checklist that connects, reads,
mirrors, writes the program's command coils only with `--allow-writes`, and
checks a lost connection and a reconnect, printing PASS or FAIL per step. Its
checklist is tested against the simulated PLC; it has not yet been run
against a real one. Its [emulator direction](../bench/plc/README.md#emulator-direction)
is the other way round, for [plant emulation](emulate.md): a controller
program for the soft PLC, `bench/plc/controller.st`, and
`bench/plc/emulate-bench.mjs`, which serves the plant over Modbus TCP and
checks that the program's outputs follow its inputs within a number of scan
cycles, that it stops the belt on a motor fault and on a jam, and that it
recovers. It is tested in CI against a JavaScript copy of the program; the
Structured Text has not yet run in a real soft PLC.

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
    { "kind": "counter", "tag": "HUB1.CNT.SHIP", "modbus": { "table": "holding", "address": 40, "type": "uint32", "order": "CDAB" } },
    { "kind": "analog", "analog": "main.speed", "unit": "m/s", "modbus": { "table": "holding", "address": 42, "type": "int16" }, "scale": 0.01 }
  ]
}
```

| Point field | |
|---|---|
| `kind` | The message it becomes: `state` (a conveyor or machine), `station` (a station or a palletizer cell), `occupancy` (a photo-eye or zone), `counter` (a running total) or `analog` (a signed or scaled value: a speed, a power, a temperature; kept apart from counters, so [strict counters](live-conveyor.md#strict-counters) can check those). |
| `tag`, `node`, `counter` or `analog` | What the message is about: a tag in the [controller mapping](live-conveyor.md#the-mapping-file), a scenario id, a counter name, or an analog value's name. |
| `unit` | Analog: the value's unit (`"m/s"`, `"kW"`), sent with each message. In TypeScript an analog point is an `AnalogBridgePoint` (`BridgePoint` keeps the kinds of 1.0). |
| `modbus`, `opcua` or `opcuaNode` | Where the value is read: a Modbus address, an OPC UA PubSub field, or a node on an OPC UA server (below). |
| `bit` | Pick one bit (0 = least significant) out of a whole-number value, as 0 or 1: a status word with a bit per photo-eye. |
| `scale`, `offset` | The value is `raw × scale + offset`. |
| `invert` | Occupancy: 0 means occupied (a photo-eye whose beam is made when clear). |
| `states` | State and station: value codes to states (`"3": "faulted"`). Without it the code is sent as it is, and the controller mapping's `states` turns it into one. A code in neither is reported, not sent. |
| `reason` | State and station: where the fault code is read (`modbus`, `opcua` or `opcuaNode`, the same kind as the point's), the value that means none (`none`, default 0) and, optionally, codes to text (`reasons`); else the code is sent and the controller mapping's `reasons` can turn it into text. |

`source` is the `source` of every message; give each bridge its own, since
sequence numbers are per source. They start at 0 (`seqStart` to start
higher). A LiveConveyor that saw a higher number from the same source takes
0 (with a time no older than the last message's), or a fall of more than
1000, as a restart, so a restarted bridge is heard at once; a late or
replayed 0 is out of order.
`validateBridgeMap(map)` lists every problem by point and field;
`ModbusPoller`, `OpcUaPubSubBridge` and `OpcUaClientBridge` throw with the same messages.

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

**OPC UA client/server.** This bridge reads PubSub only. For a controller
that offers an OPC UA server, use the [OPC UA client](#opc-ua-client) below,
or a gateway on the plant network that reads the server and publishes the
values as OPC UA PubSub JSON or plain MQTT messages. A gateway that publishes
plain JSON can publish the [controller messages](live-conveyor.md#the-messages)
themselves, which `LiveConveyor` takes with no bridge at all.

## OPC UA client

`OpcUaClientBridge` speaks the OPC UA binary protocol (`opc.tcp://`) to a
server: a PLC's own, or a gateway's. It opens a secure channel and a session,
creates one subscription, and watches the nodes the map's `opcuaNode` points
name; the server sends each change (with its status and source time), and the
bridge turns it into a controller message as the other bridges do.

It uses the open-source package [node-opcua](https://www.npmjs.com/package/node-opcua)
(MIT licence), an **optional peer dependency**: openflow3d does not install it
and runs without it. Install it beside openflow3d when you use the client:

```sh
npm install node-opcua@"^2.187.32"
```

It is loaded only when a client, `opcuaBrowse` or the simulated server
starts; without it they stop with that command in the message. Nothing in a
page script or another entry point refers to it. Node 22.13 or newer (what
node-opcua needs).

```ts run
import { opcuaClient, SimulatedOpcUaPlc } from 'openflow3d/live/node';

// An OPC UA server on this machine standing in for the PLC: its variables by name
// ("Line1.Belt.State" is the node ns=<n>;s=Line1.Belt.State).
const ua = new SimulatedOpcUaPlc({
  variables: {
    'Line1.Belt.State': { type: 'Int32', value: 1 },
    'Line1.Pal.State': { type: 'Int16', value: 2 },
    'Line1.Pal.Fault': { type: 'UInt16', value: 0 },
  },
  namespaceUri: 'urn:example:line-1',
});
await ua.listen();

const uaMap: BridgeMap = {
  version: 1,
  source: 'plc-3',
  opcuaClient: { endpoint: ua.endpoint, publishingInterval: 0.1, samplingInterval: 0.05 },
  points: [
    { kind: 'state', node: 'belt', opcuaNode: { nodeId: 'nsu=urn:example:line-1;s=Line1.Belt.State' }, states: { '1': 'running', '3': 'faulted' } },
    {
      kind: 'station',
      node: 'pal',
      opcuaNode: { nodeId: 'nsu=urn:example:line-1;s=Line1.Pal.State' },
      states: { '2': 'working', '4': 'faulted' },
      reason: { opcuaNode: { nodeId: 'nsu=urn:example:line-1;s=Line1.Pal.Fault' }, reasons: { '5': 'Stretch wrapper fault' } },
    },
  ],
};
const sim2 = new Simulation({ seed: 1 });
buildScenario(sim2, scenario);
const live2 = new LiveConveyor(sim2, { id: 'live', mode: 'shadow', faultAfter: 5 });
const client = opcuaClient(uaMap, { live: live2 }); // connects, subscribes, reconnects until stopped
await client.opened();

ua.set('Line1.Pal.Fault', 5); // the palletizer faults
ua.set('Line1.Pal.State', 4);
for (let i = 0; i < 200 && live2.equipment.find((e) => e.target === 'pal')?.state !== 'faulted'; i++) await new Promise((r) => setTimeout(r, 25));
sim2.advanceTo(10);
console.log(live2.activeAlarms.map((a) => a.text)); // [ 'pal faulted in the plant (Stretch wrapper fault), up in the model, for 5 s' ]
if (live2.activeAlarms[0]?.target !== 'pal') throw new Error('no alarm');
console.log(Object.keys(ua.requests).filter((r) => /Write|Call/.test(r))); // []: it only reads
await client.stop();
await ua.close();
```

`opcuaClient(map, options)` makes an `OpcUaClientBridge` and starts it;
`new OpcUaClientBridge(map, options)` then `start()` does the same in two
steps. `opened()` resolves when a session is open, `stop()` closes it. Options:
`live` and `onMessage` as for the other bridges, `onStatus` (connecting,
open, closed, error, with the endpoint or what went wrong), `endpoint` (to
override the map's), `identity`, `security`, `pki`, `trustUnknownServer`
and `timeout` (below).

The map's `opcuaClient` section:

| Field | |
|---|---|
| `endpoint` | `opc.tcp://host:4840`, with a path if the server has one. Never a user name or password in it. Or pass `endpoint` to the client. |
| `securityPolicy`, `securityMode` | `None` (default) or `Basic256Sha256`, `Aes128_Sha256_RsaOaep`, `Aes256_Sha256_RsaPss`; `Sign` or `SignAndEncrypt` (the default with a policy). |
| `publishingInterval` | Seconds between the server's notifications. Default 0.5. |
| `samplingInterval` | Seconds between samples of each node on the server; 0 is as fast as it can. Default 0.25; a point's `opcuaNode.samplingInterval` overrides it. |
| `queueSize` | Changes the server keeps per node between two notifications, so a fault that comes and goes within one is still seen. Default 10. |
| `keepAliveCount` | Publishing intervals with nothing to say before the server sends a keep-alive. Default 10. |
| `timeout` | Seconds to connect and to open a session. Default 10. |
| `retry` | `{ min, max }`: seconds before connecting again, doubling from `min` (0.5) to `max` (30). |

A point's `opcuaNode` is `{ "nodeId": "...", "samplingInterval": s }`. The
node id is OPC UA's text form: `ns=2;s=Line1.CV01.State`, `ns=3;i=1001`, a
GUID (`g=`) or bytes (`b=`), or with the namespace's URI instead of its index,
`nsu=urn:example:plc;s=Line1.CV01.State`. The `nsu=` form is looked up on the
server at each connection, so it still works after a server renumbers its
namespaces; prefer it. `openflow3d opcua-browse` (or `opcuaBrowse`) prints
both forms.

- **What it reads.** A node's Value: numbers (any integer or float type; 64-bit
  integers when they are exact), Boolean, String, LocalizedText (its text).
  `bit`, `scale`, `offset`, `invert`, `states` and `reason` work as for the
  other bridges. Arrays and structures are not read (reported).
- **Status.** A **Bad** value is not sent (the value is not known; `stats.bad`
  and a problem), an **Uncertain** one is (`stats.uncertain`).
- **Time.** A value's source timestamp, else its server timestamp, becomes the
  message's `t`.
- **Together.** Changes that arrive in one notification make one message per
  point: a state and its fault code changed together give one message with
  the reason, not one without it and then one with it.
- **Nodes the server does not have** (or will not let the session read) are
  reported per point (`stats.refused`, `problems`); the other points are read.
  Points that read the same node share one subscription item.
- **Reconnects.** A connection that cannot be made, is refused or is lost is
  given up entirely and made again from scratch (a new secure channel,
  session and subscription) after `retry.min` seconds, doubling to
  `retry.max` while it keeps failing. Once open again, every value is sent
  again, since the receiver may have missed changes in between.
- **Read-only.** It uses the Browse, Read, CreateSubscription and
  CreateMonitoredItems services and Publish to receive the changes. It never
  sends Write, Call, HistoryUpdate or a node management request: the bridge
  has no method for them, and the tests check what a server receives.

`opcuaBrowse(endpoint, { root, depth, max, standard, values })` lists a
server's nodes from `root` (default the Objects folder) down `depth` levels
(default 3), with each variable's data type and value, both forms of its node
id, its parent and depth, using only Browse and Read. The standard Server
object is listed but not gone into unless `standard: true`.

`SimulatedOpcUaPlc` is the test double used above and by
`examples/live/sim-opcua-plc.mjs`: an OPC UA server (from node-opcua) with
the variables you name, values and statuses you set from code (`set(name,
value, 'bad')`), optional user names and passwords, an option to require
Basic256Sha256 (`secure`), and a count of the
service requests it received (`requests`). It listens on 127.0.0.1 by
default; `close()` then `listen()` restarts it on the same port.

### Security

OPC UA has security built in; use it on a real plant.

- **Security policy and mode.** `None` sends everything in the clear and does
  not check who the server is: for tests and closed networks only. On a plant
  network use `Basic256Sha256` (or one of the AES policies) with
  `SignAndEncrypt` (or `Sign` if the server does not offer encryption), in the
  map or as `security: { policy, mode }`:

  ```json
  "opcuaClient": { "endpoint": "opc.tcp://10.0.0.20:4840", "securityPolicy": "Basic256Sha256", "securityMode": "SignAndEncrypt" }
  ```

- **Certificates.** With a policy, the client has an application certificate
  of its own and checks the server's. node-opcua makes the client's
  certificate the first time, in a folder of its own (`pki`, default a folder
  in the user's configuration directory). The server must trust it (copy
  `<pki>/own/certs/` to the server's trusted list, or accept it there), and the
  client must trust the server: the first connection puts the server's
  certificate in `<pki>/rejected/`; check it and move it to
  `<pki>/trusted/certs/`. `trustUnknownServer: true` (`--trust-server`) skips
  that check: for tests on one machine only.
- **Who the client is.** `identity`: `{ type: 'anonymous' }` (the default),
  `{ type: 'username', username, password }`, or `{ type: 'certificate',
  certificate, privateKey }` (an X.509 user certificate and its key, PEM).
  The host passes it: from its own secret store, a file or an environment
  variable. It is never kept in a bridge map (a map with a `password` key is
  refused), never in the endpoint (`opc.tcp://user:pass@host` is refused), and
  never in a status line, a problem, an error message or the log: the client
  keeps it off the object (printing or serialising a bridge does not show it)
  and takes the password and user name out of any text it passes on. A
  password over a `None` channel is still encrypted with the server's
  certificate when the server offers a user token policy for that.
- **Read-only** by construction (above): it cannot change a value on the
  plant, whatever its map or the server's permissions say. Still give it a
  user that the server lets only read.

## The command line

## The command line

```text
openflow3d live-bridge --map bridge.json [--scenario s.json [--controller-map tags.json] [--mode shadow|mirror] [--seed n]]
                       [--duration s] [--speed x] [-o messages.jsonl] [--modbus host:port] [--mqtt ws://broker] [--replay pubsub.jsonl]
                       [--opcua opc.tcp://host:4840] [--security Basic256Sha256[:Sign|:SignAndEncrypt]] [--pki folder] [--trust-server]
                       [--user name [--password-file file]] [--user-cert cert.pem --user-key key.pem] [--json]
openflow3d opcua-browse opc.tcp://host:4840 [--root nodeId] [--depth n] [--max n] [--standard] [the same connection options] [--json]
```

It runs a Modbus poller for the map's Modbus points, subscribes to the
broker for its OPC UA PubSub points, and runs the OPC UA client for its
`opcuaNode` points (`--opcua` gives or overrides the endpoint). With `--scenario`, the messages go to a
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

The OPC UA password comes from a file (`--password-file`, one line; a warning
if other users can read it) or the `OPENFLOW3D_OPCUA_PASSWORD` environment
variable, never from the command line, where it would show in process lists
and shell history (`--password` is refused before anything is printed).
`opcua-browse` prints a server's nodes as a tree, each with its class, data
type, node id and value, for writing a map's `opcuaNode` points; `--json` gives
them as a list with both forms of each node id.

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
| Characters in an OPC UA node id, endpoint | 1,000, 2,048 |
| Changes kept per node between notifications (`queueSize`) | 1,000 |
| OPC UA publishing, sampling interval | 0.01 to 3600 s, 0 to 3600 s |
| Nodes listed by `opcuaBrowse` | `max`, default 1,000, at most 100,000; `depth` at most 20 |
| Problems kept (`problems`) | the newest 100 |

These are in `BRIDGE_LIMITS` and `OPCUA_CLIENT_LIMITS`. The messages the bridges make are checked with
`checkControllerMessage` before they are sent, and `LiveConveyor`'s own limits
([live-conveyor.md](live-conveyor.md#what-it-accepts-and-what-it-does-with-bad-input))
apply as usual. See also [SECURITY.md](../SECURITY.md).

## What it does not do

- **It never writes to a PLC.** Only function codes 1 to 4 are ever sent;
  `modbusReadRequest` throws for any other. The OPC UA client only browses,
  reads and subscribes. Nothing in the library can set a coil, a register or
  a node's value on real equipment, or call a method. (The test client of the
  [plant emulator](emulate.md), `ModbusClient`, reads only unless it is made
  with `allowWrite: true`, which is meant only for the emulator.)
- No OPC UA over HTTPS or WebSockets (the client speaks `opc.tcp`), no OPC UA
  events, alarms and conditions or history (only current values of
  variables), no reverse connect, no Modbus RTU or serial lines (a
  serial-to-TCP gateway in front of them works), no MQTT over plain TCP (the
  library's client is MQTT over WebSocket), no TLS of its own for Modbus TCP
  (put a tunnel in front if the link needs one).
- No load ids from registers: occupancy from Modbus says occupied or clear;
  scans and diverter decisions with load ids come from a gateway that sends
  controller messages.
- One source per bridge map: run a bridge per PLC, each with its own `source`.
- The OPC UA client needs node-opcua, installed by you; nothing else in
  openflow3d does.
- In a browser only the OPC UA PubSub part can work (over a WebSocket broker), and
  this entry point is not built for pages; there, feed `LiveConveyor` from
  `connectMqtt` directly.
