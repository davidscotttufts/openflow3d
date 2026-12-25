# Plant emulation for virtual commissioning

`openflow3d/emulate` lets the simulation play the plant, so control code can
be tested before go-live. A controller (a PLC, a soft PLC, or a program
written in any language) connects to the emulator as it would to the plant's
I/O. It reads the sensors: photo-eyes, zones, positions, barcode scans,
equipment and station states, counters. It writes its actuator commands:
conveyor motor run, stop and speed; divert to an exit; station start; stopper
up and down. Those commands drive the equipment the map names, instead of the
model's built-in logic. Everything else keeps its built-in behaviour: sources
make loads, stations process them, routing works as usual. **Experimental (v1.x).**

> **Safety.** This is a test tool. Never point it at a plant's network, and
> never connect it to a controller that drives real equipment. It listens on
> 127.0.0.1 (this machine only) unless you give it another address. It has
> no authentication beyond an optional list of client addresses, and anyone
> who can reach it can move the model and read every value. Run it on a test
> bench, a laptop or a CI runner. The controller under test must run against
> the emulator, not against field I/O.

What it does:

- **Protocols.** A Modbus TCP server (`ModbusEmulatorServer`, on `node:net`
  with no dependency). It serves function codes 1, 2, 3 and 4 (reads) and 5,
  6, 15 and 16 (writes). Also OPC UA PubSub JSON over MQTT (`MqttEmulatorLink`):
  sensors are published, and commands are read from what the controller
  publishes. Both use the bridge map of the [live bridges](live-bridges.md),
  extended with an `emulate` section.
- **Timing.** Free-running real time; lockstep, where the controller moves
  the clock on, so a slow controller cannot miss an event; and a scan-cycle
  model, where sensors are latched and commands applied once per scan period.
- **Faults.** Photo-eyes stuck on or off, flickering or reporting late. Jams.
  Motor faults.
- **Test cases.** A small JSON format of faults at set times and the
  responses expected from the controller within deadlines: a motor stopped,
  an alarm coil set, a diverter switched. A runner writes a pass/fail report,
  as JSON or as JUnit XML for CI.

It is a Node entry point of its own, because the Modbus server opens a TCP
port. Nothing in it is in a page script.

## The workflow

1. **Model the line** as a scenario, as for any study. The emulator needs
   the conveyors, diverters, stations and stoppers the controller drives,
   with their real lengths and speeds. It also needs where each sensor is.
2. **Write the I/O map.** Write the bridge map: where each sensor value is
   (`points`), plus an `emulate` section with the commands (coils and
   registers the controller writes) and the clock. For tags, add a controller
   mapping that ties tag names to scenario ids and positions. Use the
   addresses of the real I/O list, so the control code needs no change.
3. **Run the emulator** with `openflow3d emulate`, and point the controller
   at it.
4. **Commission virtually.** Start the line, watch loads flow, divert, and
   accumulate. Then inject faults and see what the control code does.
5. **Write test cases** for the behaviour that must not regress: a jam stops
   the conveyors upstream within 5 s, a stuck photo-eye raises the alarm, a
   faulted spur makes the diverter send everything elsewhere. Run them in CI
   with `--test cases.json --junit results.xml`, in lockstep so they give the
   same result every time.
6. **Go live** with control code that has already met those faults.

## Try it

[examples/emulate](../examples/emulate) runs the invented parcel hub of
[live-conveyor.md](live-conveyor.md) under a sample control program. The
addresses, codes, timings and names are invented, and its figures are
assumptions.

| File | What it is |
|---|---|
| `parcel-hub-plant.json` | The I/O map: photo-eyes on discrete inputs 0 to 4, conveyor states on input registers 0 to 3, the scanner on 20 to 22, motor coils 0 to 3, a jam alarm coil 10, the divert register (holding 0), the clock (holding 100, input 100 to 102) |
| `control-program.mjs` | A sample control program in JavaScript, playing the part of the PLC program. It starts the motors and diverts from the barcode scan. It treats a photo-eye blocked for over 3 s as a jam: it stops upstream and sets the alarm. Give `--no-jam-handling` for the buggy version |
| `parcel-hub-cases.json` | Four test cases: the line runs and delivers; a jam on the main conveyor stops upstream within 5 s; a photo-eye stuck on raises the alarm; with the pack spur's motor faulted, everything goes on to shipping |

The scenario and the controller mapping are
`examples/live/parcel-hub.json` and `examples/live/parcel-hub-map.json`.

```sh
npm run build
node bin/openflow3d.mjs emulate examples/live/parcel-hub.json \
  --map examples/emulate/parcel-hub-plant.json --controller-map examples/live/parcel-hub-map.json \
  --modbus 1502 --lockstep --test examples/emulate/parcel-hub-cases.json --junit results.xml &
node examples/emulate/control-program.mjs --port 1502
```

prints a line for each case and each expected response, with the time it
took. It ends with `4 passed, 0 failed (JUnit XML in results.xml)`. With
`--no-jam-handling` the two jam cases fail, the command exits 1, and the
report says what happened, for example `CV01.RUN did not become 0 within 5 s
(it was 1 when the fault began)`.

In code, without a network (this runs as it is):

```ts run
import { Simulation, buildScenario } from 'openflow3d';
import { PlantEmulator, ModbusEmulatorServer, ModbusClient } from 'openflow3d/emulate';
import type { BridgeMap } from 'openflow3d/live/node';

// A source, one 6 m conveyor with a photo-eye at 5 m, and a sink.
const scenario = {
  version: 1,
  seed: 1,
  nodes: [
    { type: 'source', id: 'in', output: 'belt', rate: 600, load: { length: 0.6, width: 0.4, height: 0.3 } },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ to: [6, 0.8, 0] }] }, speed: 1, exits: ['out'] },
    { type: 'sink', id: 'out', position: [6.6, 0.8, 0] },
  ],
};
const sim = new Simulation({ seed: 1 });
buildScenario(sim, scenario);
const map: BridgeMap = {
  version: 1,
  source: 'emulator',
  modbus: { host: '127.0.0.1', port: 1502 },
  points: [{ kind: 'occupancy', tag: 'PE1', modbus: { table: 'discrete', address: 0 } }],
  emulate: {
    commands: [{ kind: 'run', name: 'BELT.RUN', node: 'belt', modbus: { table: 'coil', address: 0 } }],
    clock: { step: { modbus: { table: 'holding', address: 100 } } },
  },
};
const plant = new PlantEmulator(sim, { map, controllerMap: { version: 1, tags: { PE1: { node: 'belt', at: 5 } } } });
const server = new ModbusEmulatorServer(plant); // 127.0.0.1, any free port
await server.listen();

// The controller's side.
// ModbusClient reads only unless made with allowWrite: true; only ever to drive the emulator, never real equipment.
const plc = new ModbusClient({ port: server.port, allowWrite: true });
await plc.connect();
await plc.writeCoil(0, true); // run the belt
let seen = 0;
for (let scan = 0; scan < 300; scan++) {
  const [eye] = await plc.readDiscreteInputs(0, 1);
  seen += eye!;
  await plc.writeRegister(100, 5); // lockstep: move the plant 5 steps (0.1 s) on
}
plc.close();
await server.close();
if (sim.time !== 30) throw new Error(`the plant moved only when told: ${sim.time} s`);
if (seen === 0) throw new Error('the photo-eye never saw a load');
console.log(`30 s of plant time; the photo-eye saw a load in ${seen} of 300 scans`);
```

## The map

The map is a bridge map ([schema/bridge-map-v1.json](../schema/bridge-map-v1.json)),
the same file the [live bridge](live-bridges.md) reads, with an optional
`emulate` section. One map describes both directions:

- **`points`** are the sensors, as the live bridge has them:
  - `occupancy`: a photo-eye or zone, through a tag whose mapping gives
    `node` and `at` (and `zone`), with `invert`.
  - `state`: a conveyor or machine (running, stopped, blocked or faulted),
    with a `reason` register for the fault code.
  - `station`: idle, working, blocked or faulted.
  - `counter`: any counter, such as `ship.consumed`.
  - `analog` points (a speed, a power) have nothing in the model to come
    from: the emulator leaves them alone.

  The emulator writes each value where the live bridge would read it, so
  pointing the live bridge at the emulator gives back what the model does.
  A test checks this. States are written with the point's `states` codes,
  else the tag's, else `EMULATE_STATE_CODES`: stopped 0, running 1,
  blocked 2, faulted 3; for stations idle 0, working 1, starved 2, blocked 3,
  faulted 4, off 5.
- **`emulate.commands`** are what the controller writes. Each names the
  equipment it drives (`node`, or a `tag`) and where it is written (`modbus`
  in a coil or holding register, and/or an `opcua` field):

  | kind | drives | value |
  |---|---|---|
  | `run` | a conveyor's motor | 1 runs, 0 stops (`invert` swaps them) |
  | `speed` | a conveyor's speed | m/s = raw × `scale` + `offset`; the register starts at the conveyor's own speed |
  | `divert` | a diverter (a track with two or more exits) | an exit code: `exits` maps codes to exit ids (default the tag's `exits`, else 1 the first, 2 the second); a code with no exit holds the load at the end |
  | `start` | a station | a rising edge lets one load in; until then the station takes none |
  | `stopper` | a stopper at `at` metres along a conveyor | 1 up: loads stop with their front there; 0 down |
  | `output` | nothing | recorded only: an alarm coil, a beacon, a status word (needs `name`) |

  A command's `name` (default `<tag or node>.<kind>`) is what test cases use.
  Motors start stopped and diverters start holding, as a plant does before
  the controller runs. Writes to any address that is not a command are
  refused.
- **`emulate.sensors`** are values only an emulated plant can give:
  - `scan`: a barcode scanner at `at` along a track. Its register holds the
    destination code of the last load to pass (`codes` maps destination ids
    to numbers). Optional `seq` and `load` registers give a scan count, so
    each new scan is seen, and the load's id.
  - `position`: the distance along a track of its front load, as
    raw = (m − `offset`) / `scale`, or `empty` (default 65535).
- **`emulate.clock`**:
  - `step`: in lockstep, the controller writes a number of steps here.
  - `time`: plant time in ms, as a uint32 unless the address says otherwise.
  - `case`: the number of the test case running, from 1. A controller that
    keeps state can reset when it changes.
- **`emulate.mqtt`**: the topics for OPC UA PubSub, by default
  `openflow3d/emulate/sensors` and `openflow3d/emulate/commands`, the
  PublisherId (default the map's `source`) and DataSetWriterId (default 1)
  of the sensor messages.

`validateEmulationMap(map)` checks the shape. `new PlantEmulator(sim, { map,
controllerMap })` checks the ids against the scenario: tracks, exits,
stations, positions within a track's length, and no address used twice. Every
problem names the entry and field. The live bridge ignores the `emulate`
section, so existing maps and tools are unchanged.

## Timing and latency

- **Lockstep** (`--lockstep`, `clock: 'lockstep'`): the plant moves only
  when the controller writes a number of steps to the step register (or
  publishes the step field). The write is answered once the plant has moved
  and its sensors are updated. A controller slower than real time sees every
  change it would see on the real line at its scan rate, and the same
  commands always give the same result, step for step. A test checks this.
  This is the mode for test cases and CI. Write commands first, then the
  step (one FC16 write can carry both if they are next to each other).
  Commands take effect before the first of those steps.
- **Real time** (the default, `--speed x` to run faster): the plant follows
  the wall clock, taking up to 1000 steps per tick. Commands take effect at
  the next step. A plant too big to keep up falls behind rather than skip
  steps. The results then depend on when the controller's requests arrive,
  so they are not reproducible.
- **Scan cycle** (`--scan s`, `scan: s`): sensor values are latched every
  `s` seconds of plant time, and commands written in between take effect at
  the next update, as a PLC's I/O image is. It works with either clock.

Latency assumptions, all in plant time:

| | Without `--scan` | With `--scan s` |
|---|---|---|
| A sensor change becomes readable | at the end of the step it happens in (dt, default 0.02 s) | at the next update, up to `s` later |
| A command takes effect | at the next step (lockstep: before the first step it asks for) | at the next update, up to `s` later |
| The controller's own scan | add its period: in lockstep, the steps it writes each scan | the same |

Network time does not count in lockstep, because the plant waits. In real
time a request's round trip (well under a millisecond on 127.0.0.1) adds to
the controller's scan. Fieldbus delays, I/O module filters and drive ramps
are not modelled. A motor stops and starts at once, and a photo-eye has no
debounce. If the control code depends on them, test it on the real line too.

## Faults

`plant.inject(fault)` applies a fault now; `plant.clear(id)` ends it. In a
test case, faults have an `at` time and an optional `duration`.

| type | what | fields |
|---|---|---|
| `stuck` | a photo-eye or zone stuck on (sees a load) or off | `sensor` (its tag), `on` |
| `flicker` | on and off in turn | `sensor`, `period` (s each) |
| `delay` | reports what it saw `delay` seconds ago | `sensor`, `delay` |
| `jam` | the load at, or next to reach, `position` sticks there (its front 5 cm past it, so it covers a photo-eye there); loads behind queue | `node`, `position` |
| `motor` | the conveyor stops whatever it is told, and reports faulted with the fault code `reason` (default 1) in its reason register | `node`, `reason` |

## Test cases

A test file ([schema/emulator-tests-v1.json](../schema/emulator-tests-v1.json)):

```json
{
  "version": 1,
  "name": "Parcel hub control program",
  "cases": [
    {
      "name": "a jam on the main conveyor stops the conveyors upstream and raises the alarm",
      "duration": 90,
      "faults": [{ "at": 55, "type": "jam", "node": "main", "position": 5 }],
      "expect": [
        { "command": "CV01.RUN", "equals": 0, "within": 5 },
        { "command": "JAM-ALARM", "equals": 1, "within": 5 }
      ]
    }
  ]
}
```

Each case runs a fresh plant, with the case's `seed` if given, for
`duration` seconds of plant time. An expectation is one of:

- `{ command, equals, within, after }`: the command has the value `equals`
  at some time from when fault number `after` (default 0) begins until
  `within` seconds later. If it already has it when the fault begins, that
  counts, with a response time of 0.
- `{ command, never }`: the command never has that value during the case.
- `{ counter, atLeast, atMost }`: a counter at the end of the case, such as
  "delivered at least 5" (`atLeast` over `atMost` is refused: it could never
  pass).

`runEmulatorTests` runs the cases one after another against the same server.
The controller sees the case register change and time start again from 0. A
case that does not reach its end within `--timeout` seconds of wall time
(default 120) fails, for a controller that stopped stepping. The report gives
each expectation with what happened. `emulatorJunitXml(report)` writes one
testsuite with one testcase per case and a failure for each case that failed.

For a soft PLC as the controller, [bench/plc](../bench/plc/README.md#emulator-direction)
has a Structured Text program for an invented conveyor, its map, and a
checklist that runs the emulator and checks the program's responses
(tested in CI against a JavaScript copy of the program; not yet run in a
real soft PLC).

## The command line

```sh
openflow3d emulate <scenario.json> --map map.json [--controller-map tags.json]
                   [--modbus [host:]port] [--mqtt ws://broker:9001]
                   [--lockstep | --speed x] [--scan s] [--duration s] [--seed n]
                   [--allow 127.0.0.1,::1]
                   [--test cases.json [--junit out.xml] [--timeout s]] [--json]
```

- `--modbus 1502` listens on 127.0.0.1:1502. With a host
  (`--modbus 0.0.0.0:1502`) it warns that this is not this machine only.
- `--allow` limits which client addresses may connect.
- `--mqtt` connects to a broker over WebSocket.

Without `--test`, the emulator serves until `--duration` seconds of plant
time, or Ctrl-C, then prints a summary (`--json` for JSON). With `--test`, it
runs the cases, prints a line for each case and each expected response, and
exits 1 if any case fails.

## Limits

- **Modbus.** Requests within the protocol's own limits: 2000 bits or 125
  registers a read, 1968 bits or 123 registers a write, 260-byte frames. A
  frame that breaks the protocol closes the connection. At most 8
  connections by default (`maxConnections`), and 64 KiB waiting per
  connection (`maxBuffered`). One step request may ask for at most 6000 steps
  (`maxSteps`).
- **Exception codes.**
  - 1: a function code not served.
  - 2: an address that is not a command, a write that would cover one, or
    past 65535.
  - 3: a quantity, byte count, length or value out of range, or too many
    steps.
  - 4: the plant is detached, or the model threw.
  - 11: a unit id the map does not use.
- **MQTT.** QoS 0. Payloads up to 1 MiB, the live bridge's limit. A command
  with a Bad status, or one that is not a number or true or false, is
  counted as a problem and not applied.

## What it does not do

- It is not a safety test. It cannot show that a safety function (an
  e-stop, a light curtain, a guard door) meets its required safety level.
  Those are tested on the machine.
- No OPC UA client/server, no PROFINET or EtherNet/IP. Put a gateway that
  speaks Modbus TCP or OPC UA PubSub between the soft PLC and the emulator.
- Drives, brakes and sensors are ideal unless a fault says otherwise: no
  ramps, no debounce, no I/O filter times.
- One emulator per scenario. Several controllers can connect to the one
  server, each to its own addresses.
