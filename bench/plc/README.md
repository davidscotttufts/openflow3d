# Soft-PLC test bench

The live bridges ([docs/live-bridges.md](../../docs/live-bridges.md)) are
tested in CI against simulated PLCs that run inside the test process
(`SimulatedModbusPlc`, `SimulatedOpcUaPlc`). This kit is for the next step:
the Modbus TCP bridge against a **real soft PLC** on your own machine, running
a small IEC 61131-3 program, so the bridge meets another implementation of the
protocol, a real scan cycle and a real runtime that stops and starts.
The [emulator direction](#emulator-direction) turns it round: the soft PLC
runs a controller program and openflow3d plays the plant.

Nothing here installs or downloads anything. You install the soft PLC
yourself, from its project's own instructions.

| File | What it is |
|---|---|
| `conveyor.st` | The PLC program, Structured Text: one conveyor with run and stop commands, a photo-eye, a fault with its code, a carton counter |
| `conveyor-modbus.json` | The bridge map: which Modbus address is which tag (127.0.0.1:502) |
| `conveyor-map.json` | The controller map: tags to the scenario's conveyor, state codes, the fault text |
| `conveyor-scenario.json` | The model: a source, conveyor `cv1` (10 m) and a sink |
| `run-bench.mjs` | The checklist: connect, read, mirror, write (only with `--allow-writes`), lost connection, reconnect |
| `controller.st` | [Emulator direction](#emulator-direction): the controller program, Structured Text, which reads the plant openflow3d plays and writes run, divert and alarm outputs |
| `controller.mjs` | A JavaScript copy of `controller.st` (CI runs it; you can too, with no soft PLC) |
| `emulator-map.json` | The emulator's I/O map: sensors and commands at the addresses `controller.st` uses (127.0.0.1:1502) |
| `emulator-tags.json` | Its tags: the drive's state codes, the photo-eye at 9 m, the counters |
| `emulator-scenario.json` | The plant: a source (a carton every 2 s), conveyor `cv1` (10 m) with a two-way divert at its end, sinks `out` and `reject` |
| `emulate-bench.mjs` | The emulator direction's checklist: connect, start, outputs follow inputs, divert, fault stop, fault recovery, jam stop, jam recovery |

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

## Emulator direction

Steps 1 to 5 point openflow3d at a soft PLC that plays the plant. This is
the other way round, virtual commissioning ([docs/emulate.md](../../docs/emulate.md)):
the **soft PLC is the controller** and **openflow3d plays the plant**. The
soft PLC runs `controller.st`; its Modbus master polls openflow3d's plant
emulator (a Modbus TCP server) for the photo-eye and the drive's state, and
writes the program's outputs back; `emulate-bench.mjs` watches what the
program does and runs a checklist on it.

**Status:** the checklist runs in CI end to end against `controller.mjs`, a
JavaScript copy of `controller.st` that plays the soft PLC as an in-process
Modbus master (`test/plc-bench-emulate.test.ts`, in lockstep), and with a
copy that ignores the drive's fault, which must fail. **Untested:**
`controller.st` has not been compiled or run in a real soft PLC; the
located addresses (`%IX100.0`, `%IW100`, `%QX100.0`, `%QW100`) are the
common layout of a soft PLC's Modbus master and may differ in yours; the
master's polling and the real-time timings of a real runtime have not been
measured against the checklist's limits; and a runtime in a container
reaching the emulator on the host has not been tried. The ROADMAP item stays
open until a real soft PLC has passed it.

### The plant's I/O

The emulator serves these (`emulator-map.json`, Modbus addresses from 0).
The soft PLC's Modbus master reads the first two blocks and writes the last
two; `controller.st` declares each at the address in the last column.

| Emulator: table, address | What | `controller.st` | Located at |
|---|---|---|---|
| discrete input 0 | The photo-eye at 9 m on `cv1`: 1 while a carton breaks the beam | `PhotoEye` | `%IX100.0` |
| input register 0 | The drive's state: 0 stopped, 1 running, 2 blocked, 3 faulted | `DriveState` | `%IW100` |
| input register 1 | The drive's fault code: 0 none, 7 motor overload | `DriveFault` | `%IW101` |
| input registers 2, 3 | Cartons to `out` and to `reject` (not read by the program) | | |
| coil 0 | Run the belt (1) or stop it (0) | `RunCmd` | `%QX100.0` |
| coil 1 | The photo-eye as the program saw it: the checklist's latency probe | `EyeEcho` | `%QX100.1` |
| coil 2 | The alarm: on while faulted or jammed | `Alarm` | `%QX100.2` |
| holding 0 | The divert at the end of `cv1`: 1 on to `out`, 2 to `reject` (0, the start, holds cartons at the end) | `Divert` | `%QW100` |
| holding 1 | The alarm code: 0 none, the drive's fault code, 20 jam | `AlarmCode` | `%QW101` |
| holding 2 | Lockstep only: plant steps (0.02 s each) per write; refused in real time | `StepsOut` | `%QW102` |

What the program does, every scan (20 ms task):

- runs the belt once the drive has been free of a fault for 1 s, and not
  while jammed;
- stops it when the drive reports faulted (state 3), and sets the alarm with
  the drive's fault code;
- calls it a jam when the photo-eye stays blocked for 3 s while the belt is
  meant to run: stops the belt, alarm code 20, and tries again 5 s later (if
  the carton is still stuck, the eye stays blocked and it stops again);
- counts cartons at the eye and sends every 5th to `reject`, setting the
  divert as each carton's front reaches the eye, 1 m before the divert;
- copies the photo-eye to coil 1.

### E1. Start the emulator

```sh
npm ci && npm run build
node bench/plc/emulate-bench.mjs                 # 127.0.0.1:1502, real time
```

It listens on 127.0.0.1:1502 (this machine only) and waits up to `--wait`
seconds (default 120) for a controller. The plant does not move until one
connects. Other flags: `--port`, `--cycle` (the controller's scan or polling
period, default 0.1 s) and `--cycles` (how many of them a response may take,
default 5: a 0.5 s limit), `--watch` (default 30 s), `--lockstep`, `--json`.

If the soft PLC runs in a container, 127.0.0.1 inside it is not your
machine. Either run the container with host networking, or listen on the
address the container can reach and allow only the container:
`--listen 172.17.0.1 --allow-remote --allow 172.17.0.2` (Docker's default
bridge; check yours). `--allow-remote` is refused without being asked for,
and the emulator warns that it is not this machine only. Never put it on a
plant's or office network. (Untested.)

*Proves:* nothing yet; there is a plant to connect to.

### E2. Load the program and point the Modbus master at the emulator

1. In the runtime's web interface, Programs: upload `bench/plc/controller.st`
   and compile it (remove the `CONFIGURATION` block if your runtime makes
   its own).
2. Add a remote Modbus device (OpenPLC calls them "slave devices"): Modbus
   TCP, IP 127.0.0.1 (or the address of E1), port 1502, unit id 1, and:
   - discrete inputs: start 0, size 1;
   - input registers: start 0, size 2;
   - coils: start 0, size 3;
   - holding registers to write: start 0, size **2** (3 only with
     `--lockstep`, below);
   - a polling period of 100 ms (pass `--cycle` with yours).
3. Check where the runtime places that device's values. The program assumes
   the first remote device starts at `%IX100.0`, `%IW100`, `%QX100.0` and
   `%QW100`. If yours differs, change the `AT` addresses in `controller.st`,
   not the emulator's map.
4. Start the PLC. **Its program must drive only the emulator**: a runtime
   with real I/O wired to equipment is not a bench.

*Proves:* the program compiles in a real IEC 61131-3 runtime, and its
master can reach the emulator.

### E3. Watch the checklist

As soon as the master connects, the plant starts and the checklist runs,
about 55 s in real time. Each step prints `PASS`, `FAIL` or `SKIP` with what
it saw, then a JSON summary; the exit code is 1 if a step failed.

| Step | What the checklist does | What a PASS proves |
|---|---|---|
| `connect` | Waits for a Modbus connection | The soft PLC's master opens a connection to openflow3d's server |
| `start` | Waits 1 s (the program's start delay) plus the limit | The master reads the drive's state and writes coil 0 and holding 0: the belt runs, the divert is set |
| `follow` | Watches `--watch` s of cartons, timing each photo-eye change against coil 1 | Outputs follow inputs within `--cycles` × `--cycle`: the whole loop (emulator, master poll, scan, master write) in time |
| `divert` | Counts cartons at the two sinks | The program's counting and divert logic, through a real holding register, with every 5th carton in `reject` |
| `fault-stop` | Injects a motor fault (fault code 7) | The program sees state 3, stops the belt and sets the alarm with code 7 within the limit |
| `fault-recovery` | Clears the fault 3 s later | It does not restart while faulted, and restarts 1 s after the fault clears, alarm off |
| `jam-stop` | Jams a carton under the photo-eye | Its jam timer: the belt stops 3 s after the eye blocks, alarm code 20 |
| `jam-recovery` | Clears the jam 1 s after the stop | It retries after 5 s, and the belt keeps running with cartons leaving |

What to watch while it runs:

- the runtime's monitoring page, if it has one: `RunCmd`, `Alarm`,
  `AlarmCode` and `Divert` change as the steps say;
- `follow`'s worst echo time: with a 100 ms poll it should be well under
  the limit. If it fails, raise `--cycles`, or shorten the master's polling
  period, and say which in what you send back;
- `modbus.exceptions` in the summary: anything but 0 means the master wrote
  an address the emulator does not take (holding 2 in real time, say) or
  read past the map.

### Lockstep (optional)

With `--lockstep`, the plant moves only when the controller writes a number
of steps to holding register 2, so a slow controller cannot miss anything.
Set the master's holding-register write block to size 3; `controller.st`
writes `StepsPerScan` (5, so 0.1 s of plant time per write). The master
writes at its polling period, not the program's scan, so the plant runs at
about `StepsPerScan` × 0.02 s per poll while the program's timers keep wall
time: the checklist's timings then assume the poll matches `--cycle`.
Real time is the mode to try first. (Untested on a soft PLC.)

### Without a soft PLC

`controller.mjs` is the program in JavaScript, and runs the checklist the
same way:

```sh
node bench/plc/emulate-bench.mjs &
node bench/plc/controller.mjs                     # every step PASS
node bench/plc/emulate-bench.mjs --lockstep &
node bench/plc/controller.mjs --lockstep          # the same, as fast as it can go
node bench/plc/emulate-bench.mjs &
node bench/plc/controller.mjs --ignore-faults     # the buggy version: fault-stop FAIL
```

### What to send back

The JSON summary, the runtime's name and version, how it was run, the
master's polling period and `--cycle`/`--cycles`, and any change you made to
`controller.st`'s addresses. With every step PASS, the ROADMAP item "Tried
against a soft PLC or bench PLC" can note the soft-PLC run.

## Not covered

- A hardware PLC or a protocol gateway, and a recorded site feed for mirror
  and shadow mode.
