# Soft-PLC test bench

The live bridges ([docs/live-bridges.md](../../docs/live-bridges.md)) are
tested in CI against simulated PLCs that run inside the test process
(`SimulatedModbusPlc`, `SimulatedOpcUaPlc`). This kit is for the next step:
the Modbus TCP bridge against a **real soft PLC** on your own machine, running
a small IEC 61131-3 program, so the bridge meets another implementation of the
protocol, a real scan cycle and a real runtime that stops and starts.

Nothing here installs or downloads anything. You install the soft PLC
yourself, from its project's own instructions.

| File | What it is |
|---|---|
| `conveyor.st` | The PLC program, Structured Text: one conveyor with run and stop commands, a photo-eye, a fault with its code, a carton counter |
| `conveyor-modbus.json` | The bridge map: which Modbus address is which tag (127.0.0.1:502) |
| `conveyor-map.json` | The controller map: tags to the scenario's conveyor, state codes, the fault text |
| `conveyor-scenario.json` | The model: a source, conveyor `cv1` (10 m) and a sink |
| `run-bench.mjs` | The checklist: connect, read, mirror, write (only with `--allow-writes`), lost connection, reconnect |

Everything in it is invented: the conveyor, the tags, the codes.

**Status:** the checklist is tested in CI against the in-process simulated PLC
(`test/plc-bench.test.ts`). It has **not yet been run against a real soft
PLC**; the ROADMAP item stays open until it has.

## The address table

`conveyor.st` and `conveyor-modbus.json` agree on these addresses. Modbus
addresses are counted from 0, as sent in the request.

| PLC variable | Located at | Modbus table, address | Read or written by | Meaning |
|---|---|---|---|---|
| `CmdRun` | `%QX0.0` | coil 0 | the bench, only with `--allow-writes` | Run request (pulsed) |
| `CmdStop` | `%QX0.1` | coil 1 | the bench, only with `--allow-writes` | Stop request (pulsed) |
| `PhotoEye` | `%QX0.2` | coil 2 | the bridge (FC1), tag `BENCH.CV1.PE1` | TRUE while a carton breaks the beam; the model's eye is 9 m along `cv1` |
| `SimFault` | `%QX0.3` | coil 3 | the bench, only with `--allow-writes` | Simulate a motor overload while TRUE |
| `FaultReset` | `%QX0.4` | coil 4 | the bench, only with `--allow-writes` | Clear the fault once `SimFault` is off (pulsed) |
| `StateCode` | `%QW0` | holding 0 | the bridge (FC3), tag `BENCH.CV1.STATE` | 0 stopped, 1 running, 3 faulted |
| `FaultCode` | `%QW1` | holding 1 | the bridge (FC3), the state's reason | 0 none, 7 motor overload ("Motor overload (simulated)") |
| `Count` | `%QW2` | holding 2 | the bridge (FC3), tag `BENCH.CNT.OUT` | Cartons past the eye (uint16, wraps at 65535) |

The program owns coil 2 and holding 0 to 2; it only reads coils 0, 1, 3 and 4,
so a Modbus write to them is not overwritten on the next scan.

With no I/O hardware, a photo-eye input cannot change, so the program makes
its own cartons: while the belt runs, one breaks the beam for 0.6 s every 2 s,
and each one that clears it is counted. That is why the eye is a coil (an
output the program writes) and not a discrete input.

The table assumes the common soft-PLC layout, `%QX0.n` as coil n and `%QWn`
as holding register n. **Check your runtime's Modbus addressing page.** If it
maps them elsewhere, change the addresses in `conveyor-modbus.json` (and the
command coils at the top of `run-bench.mjs`) rather than the program; the
`read` step below fails with "no value" or an unknown state code until they
agree.

## 1. Run OpenPLC Runtime

OpenPLC (the OpenPLC Project's OpenPLC Runtime) is an open-source soft PLC
(IEC 61131-3); its runtime compiles a Structured Text program, runs it on a
fixed scan cycle and serves its variables over Modbus TCP. Its project
documents two common ways to run the runtime; **follow its own README for the
current commands**, since they change between releases:

- **Docker:** build or pull the runtime's image as its documentation says,
  and publish two ports: the web interface's and Modbus TCP's (502). If port
  502 is taken or needs privileges on your host, publish the container's 502
  on another host port (1502, say) and pass `--port 1502` below.
- **From source:** clone the runtime's repository and run its install script
  for your platform, then its start script.

Either way, open the runtime's web interface in a browser on the same machine
(the address and the first login are in its documentation; change the
password), then:

1. Settings: enable the **Modbus server** on port 502 (or the port you
   published). Leave the other protocols as they are. If there is a hardware
   layer setting, choose the one with no physical I/O.
2. Keep the runtime on this machine (or a VM on the bench). It should not be
   reachable from a plant or office network.

*Proves:* nothing about openflow3d yet; you have a soft PLC with a Modbus
server.

## 2. Load the program

1. Programs: upload `bench/plc/conveyor.st` and compile it. The file holds the
   program and its configuration (one task, a 20 ms cycle). If your runtime
   wants only the `PROGRAM ... END_PROGRAM` part, or makes its own
   configuration, remove the `CONFIGURATION` block at the end.
2. Start the PLC. Its monitoring page, if it has one, shows `StateCode` 0 and
   `Count` 0.

*Proves:* the program compiles and scans in a real IEC 61131-3 runtime.

## 3. Build openflow3d and run the checklist, reading only

```sh
npm ci && npm run build
node bench/plc/run-bench.mjs                  # 127.0.0.1:502
node bench/plc/run-bench.mjs --port 1502      # if you published another port
```

Each step prints `PASS`, `FAIL` or `SKIP` with what it saw, then a JSON
summary (`--json` for one line); the exit code is 1 if a step failed.

| Step | What it does | What a PASS proves |
|---|---|---|
| `connect` | Starts the bridge (`ModbusPoller`) on the bench map, host and port | The bridge opens a Modbus TCP connection to a real server |
| `read` | Waits for a value from every point | The bridge's requests (FC1, FC3), framing and decoding work against a real server, and the address table matches the runtime |
| `mirror` | Feeds a `LiveConveyor` in mirror mode on `conveyor-scenario.json`, then watches for `--watch` seconds (default 3) | The model follows the plant: `cv1` stopped, running or down as the PLC says |
| `write` | Skipped: writes are refused without `--allow-writes`, and nothing but reads is sent | (that the bench is read-only by default) |
| `lost-connection` | Asks you to stop the PLC, then waits for the bridge to notice | The bridge sees a real server go away (a closed connection or timeouts) |
| `reconnect` | Asks you to start it again, then waits for the bridge to reconnect and send every value again | Back-off and reconnect work against a real restart, and the receiver is brought up to date |

For the last two, stop the PLC the hard way: stop the runtime or its
container, not only the program (a runtime may keep its Modbus server up with
the program stopped, which the bridge cannot tell from a quiet line). They are
skipped with `--skip-lost` or when there is no terminal to ask you in.

Other flags: `--host` (default 127.0.0.1; the script never picks another),
`--unit` (Modbus unit id, default 1), `--timeout` (seconds per wait, default 5).

## 4. Run it again with writes

```sh
node bench/plc/run-bench.mjs --allow-writes
```

The `write` step then pulses `CmdRun`, waits for the belt to run and for
cartons to be counted, sets `SimFault` and waits for the fault with its text,
clears it, pulses `FaultReset` and `CmdStop`, and leaves the belt stopped.

*Proves:* the bridge follows changes the program makes on its scan cycle
(running, the counter rising, a fault with its reason, the reset), and the
model follows them in mirror mode.

About these writes:

- They are made by openflow3d's small test client (`ModbusClient` from
  `openflow3d/emulate`, made with `allowWrite` only when `--allow-writes` is
  given). The bridge itself never writes; nothing in `openflow3d/live/node`
  can.
- Only the four command coils (0, 1, 3, 4) can be written; any other address
  is refused before anything is sent.
- A host that is not this machine also needs `--allow-remote-writes`, for a
  soft PLC in a VM on the bench. **Never run the write step against a PLC
  connected to equipment.**

## 5. Try the command line too

The same map works with the bridge's own command, for a longer look:

```sh
node bin/openflow3d.mjs live-bridge --map bench/plc/conveyor-modbus.json \
  --controller-map bench/plc/conveyor-map.json \
  --scenario bench/plc/conveyor-scenario.json --mode mirror --duration 60
```

(add `--modbus 127.0.0.1:1502` for another port). Start and stop the belt
from the runtime's monitoring page, if it lets you force values, or with
`run-bench.mjs --allow-writes` in another terminal.

## What to send back

The JSON summary of a run with `--allow-writes` (it has no secrets: host,
port, steps, the bridge's counts and its last problems), the runtime's name
and version, and how it was run (Docker or source, host OS). With a PASS on
every step, the ROADMAP item "the bridges against a real PLC or gateway on a
bench" can note the soft PLC run; it stays open for a hardware PLC or
gateway and for a recorded site feed.

## OPC UA (not covered by the checklist; untested)

`run-bench.mjs` speaks Modbus only. The OPC UA client bridge
(`OpcUaClientBridge`, [docs/live-bridges.md#opc-ua-client](../../docs/live-bridges.md#opc-ua-client))
works with any OPC UA server over `opc.tcp://`, so it can be tried by hand
against an open-source one: a soft PLC that offers an OPC UA server, or a
standalone server such as the example server of open62541 (an open-source C
implementation of OPC UA). It needs the optional package node-opcua, which
you install yourself (see the docs). Then:

1. Make the server hold three variables like the Modbus points above (a state
   code, a fault code, a count, and a Boolean photo-eye).
2. `node bin/openflow3d.mjs opcua-browse opc.tcp://127.0.0.1:4840 --depth 4`
   lists its nodes with both forms of each node id.
3. Copy `conveyor-modbus.json` to a new map, replace each point's `modbus`
   (and the reason's) with `opcuaNode: { "nodeId": "nsu=...;s=..." }`, drop
   the `modbus` section and add `"opcuaClient": { "endpoint":
   "opc.tcp://127.0.0.1:4840" }`.
4. Run the `live-bridge` command of step 5 with that map.

What is untested: none of this has been run against a server other than the
node-opcua one the tests start (`SimulatedOpcUaPlc`); security policies,
certificates and user tokens against another implementation; and how a soft
PLC names its variables. OPC UA PubSub has no bench here either; it is tested
from recordings and the library's MQTT client.

## Not covered

- Plant emulation the other way round (the soft PLC as the controller, the
  model as the plant, `openflow3d emulate`): a later bench, with a program
  that writes commands and reads sensors.
- A hardware PLC or a protocol gateway, and a recorded site feed for mirror
  and shadow mode.
