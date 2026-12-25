# Co-simulation and physics checks

`openflow3d/cosim` lets openflow3d run in step with other simulation tools.
Another tool can drive openflow3d one step at a time, and openflow3d can
drive other tools the same way. The interface follows the ideas of FMI 3.0
Co-Simulation (the Functional Mock-up Interface standard): each participant
is instantiated, initialised, stepped with `doStep(currentTime, stepSize)`,
reads and writes typed variables, can save and restore its state, and is
terminated.

It has:

- a **model description** (JSON, `schema/cosim-model-v1.json`): the variables
  a participant shares, with causality (input, output, parameter),
  variability, type, unit and start value. For openflow3d itself, each
  variable is bound to something in the model: a conveyor's speed, a divert,
  a source's rate, a station, a counter, a KPI;
- **masters**: fixed-step Jacobi and Gauss-Seidel coupling, with
  event-aware stepping (a step is shortened to land on an output change);
- **transports**: in-process, and line-delimited JSON-RPC 2.0 over stdio or
  a local TCP socket, so a participant written in any language can join;
- an **FMI 3.0 `modelDescription.xml`** writer, for documentation and to
  prepare interop with FMI tools;
- **binary FMUs**: another tool's FMI 2.0 or 3.0 co-simulation FMU loaded
  and run as a participant (`loadFmu`, Node only, through the optional
  package koffi; the FMU's binary is native code, so you must allow it);
- an example of **physics where it matters**: a rule-of-thumb check of
  cartons tipping or sliding on a curve, run beside the flow simulation.

The module is experimental (v1.x): it may change in a minor release, with a
CHANGELOG note. It is not part of `openflow3d.js` or any page bundle.
`openflow3d/cosim/node` holds the stdio, child process and TCP transports
and `loadFmu` (Node only).

## Quick start: openflow3d and a tank

A belt where a carton enters every 2.5 s, coupled to a tank (a reference
participant with a closed-form answer) whose inflow is the number of cartons
so far.

```ts run
import { CoSimulation, SimParticipant, TankParticipant } from 'openflow3d/cosim';

const belt = {
  version: 1 as const,
  name: 'belt',
  seed: 3,
  nodes: [
    { type: 'source' as const, id: 'src', output: 'belt', interval: 2.5 },
    { type: 'track' as const, id: 'belt', path: { start: [0, 0.8, 0] as [number, number, number], segments: [{ straight: 4 }] }, speed: 1, exits: ['out'] },
    { type: 'sink' as const, id: 'out' },
  ],
};

const plant = new SimParticipant({
  name: 'plant',
  scenario: belt,
  model: {
    cosim: 1,
    name: 'belt',
    variables: [
      { name: 'entered', type: 'Int64', causality: 'output', bind: { track: 'belt', field: 'entered' } },
      { name: 'speed', type: 'Float64', causality: 'input', start: 1, unit: 'm/s', bind: { track: 'belt', field: 'speed' } },
    ],
  },
});
const tank = new TankParticipant('tank', { gain: 1, drain: 0.2 });

const co = new CoSimulation({
  participants: [plant, tank],
  connections: [{ from: 'plant.entered', to: 'tank.inflow' }],
  algorithm: 'jacobi',
  stepSize: 1,
  record: ['plant.entered', 'tank.level'],
});
await co.initialize();
await co.run(10);
await co.terminate();
console.log(co.rows.at(-1)); // { t: 10, values: { 'plant.entered': 5, 'tank.level': ... } }
if (co.rows.at(-1)!.values['plant.entered'] !== 5) throw new Error('expected 5 cartons by 10 s');
```

## The participant interface

Every participant (`CosimParticipant`) has a `name`, a `model` (its model
description) and these methods. They may return a promise; masters always
await them.

| Method | FMI 3.0 | What it does |
|---|---|---|
| the constructor | `fmi3InstantiateCoSimulation` | Creates it, in the *instantiated* state |
| `enterInitializationMode(startTime, stopTime?)` | `fmi3EnterInitializationMode` | Starts initialisation |
| `exitInitializationMode()` | `fmi3ExitInitializationMode` | Into *step mode* |
| `setValues({ name: value })` | `fmi3SetFloat64` and the others | Inputs; parameters while initialising; tunable parameters at any time |
| `getValues([name])` | `fmi3GetFloat64` and the others | Any variable |
| `doStep(currentTime, stepSize, { earlyReturnAllowed })` | `fmi3DoStep` | Advances; returns `earlyReturn`, `lastSuccessfulTime`, `eventHandlingNeeded`, `terminateSimulation` |
| `getState()` / `setState(id)` / `freeState(id)` | `fmi3GetFMUState` and the others | Save and restore the whole state (rollback) |
| `terminate()` | `fmi3Terminate` | Ends it |

Values are typed: `Float64` (a finite number), `Int64` (a whole number
within ±2^53, the most JSON numbers hold exactly), `Boolean` and `String`.
A call out of order (a step before initialisation, setting an output,
setting a fixed parameter in step mode, a wrong type) throws a `CosimError`
that says what is wrong; a `setValues` call with one bad value sets none.

To write a participant in TypeScript, extend `ParticipantBase`: it handles
the phases, the checks and saved states, and you write `advance` (and, for
rollback, `saveExtra` and `restoreExtra`). `TankParticipant`
(`src/cosim/tank.ts`) is a short example.

## openflow3d as a participant

`SimParticipant` builds a scenario (or runs your `create` function) and
drives the ordinary `Simulation` from outside. Nothing in the engine
changes: a model run through it, with no input changed, gives exactly the
same results as one run on its own.

Each variable's `bind` says what it reads or sets:

| Bind | Fields | Type | Inputs and outputs |
|---|---|---|---|
| `track` | `speed` (m/s, 0 to 100 as an input) | Float64 | input or output |
| | `running` | Boolean | input or output: false stops the conveyor |
| | `divert` | Int64 | input or output: the exit (counted from 0) every load takes from now on; -1 gives routing back to the model |
| | `loads`, `blocked` | Int64, Boolean | outputs |
| | `occupied` (with `at` and `zone`, m) | Boolean | output: a photo-eye or zone |
| | `entered` | Int64 | output: loads that entered the track so far |
| | `lastLoad`, `lastLength`, `lastWidth`, `lastHeight`, `lastSpeed` | Int64, Float64 | outputs: the last load that entered, and the track's speed then (0 before the first) |
| | `radius` (m) | Float64 | output: the tightest bend, worked out from the path's points (0 when straight) |
| `equipment` | `down` | Boolean | input or output: any failure target (a node, `aisle:lift`, ...) |
| `source` | `rateFactor` | Float64 | input or output: gaps are divided by it from the next arrival on (1 is the scenario's own) |
| | `count` | Int64 | output |
| `station` | `occupancy`, `down` | Int64, Boolean | outputs |
| `counter` | (none) | Float64 | output: a metrics counter such as `out.consumed` |
| `kpi` | (none) | Float64 | output: one of the scenario's KPIs, by name |

Inputs take their start values at `enterInitializationMode`, so give the
model's own figure as the start when you don't mean to change it.

Some rules:

- **Step sizes** must be whole multiples of the scenario's `dt` (0.02 s by
  default). The participant reports it as `fixedInternalStepSize`. It starts
  at time 0.
- **Early return.** An output with `"earlyReturn": true` ends a step at the
  first simulation step in which it changed, when the master allows it. That
  is how a master lands on "a carton reached the curve" instead of finding it
  up to a step late.
- **Saved states replay.** openflow3d has no snapshot of a running
  simulation. A saved state is the step count plus the inputs set so far;
  restoring it rebuilds the model from its seed and replays those inputs at
  the same steps. Because runs are deterministic this is exact, also when a
  different input is then set (a new branch). It costs a re-run from time 0,
  so masters should step openflow3d first (see below) and restore it rarely.
- **Sources found by id**: a scenario's sources are in the built scenario; a
  model built in code with `create` has its sources looked up among the
  simulation's steppers.

## Masters: Jacobi and Gauss-Seidel

`CoSimulation` steps its participants with a fixed communication step:

- **Jacobi**: every participant's inputs are set from the outputs all had at
  the start of the step; then each steps. The order of participants makes no
  difference.
- **Gauss-Seidel** (the default): in order, each participant's inputs are
  set from the latest outputs (those already stepped are at the end of the
  step), then it steps.

Connections go from an output to an input (or a tunable parameter) of
another participant: the same type, or Int64 into Float64; units must match
when both have one, and are never converted. `record` keeps the chosen
outputs at every communication point in `co.rows`; `run(until)` cuts the
last step to land on `until`.

Calls are made one at a time, in order, so a co-simulation is deterministic;
a served participant answers in the order the calls came, errors included:
the same participants and options give the same rows (tested).

How far apart the two can be: with a fixed step of `h`, each input lags by up
to one step under Jacobi, and only for participants stepped later under
Gauss-Seidel. In the tests, a tank fed by a load count differs between the
two by at most `gain/drain` × the change of the count in one step, as the
closed form says.

### Event-aware stepping

With `eventAware: true`, participants may return early. When one does, at
time `t_e`, the step ends at `t_e` for everyone:

- participants not yet stepped step to `t_e`;
- participants already stepped past `t_e` are restored with `setState` and
  stepped again to `t_e`;
- under Gauss-Seidel the early participant steps again too when others went
  back (its inputs came from the longer step); under Jacobi it stays.

A participant that may return early (`capabilities.mightReturnEarly`) needs
every participant stepped before it to be able to restore its state; the
master refuses the set-up otherwise, and says so. Put openflow3d first: it
then never needs restoring. `co.stats` counts steps, shortened steps and
rollbacks.

## Transports: any language can join

Participants in another process speak line-delimited JSON-RPC 2.0: one JSON
object per line, UTF-8, LF (CRLF is accepted). The methods are those of the
table above, with named params:

```text
→ {"jsonrpc":"2.0","id":1,"method":"describe","params":{}}
← {"jsonrpc":"2.0","id":1,"result":{"cosim":1,"name":"tank","variables":[...]}}
→ {"jsonrpc":"2.0","id":2,"method":"doStep","params":{"currentTime":0,"stepSize":1,"earlyReturnAllowed":false}}
← {"jsonrpc":"2.0","id":2,"result":{"earlyReturn":false,"lastSuccessfulTime":1,"eventHandlingNeeded":false,"terminateSimulation":false}}
→ {"jsonrpc":"2.0","id":3,"method":"getValues","params":{"names":["level"]}}
← {"jsonrpc":"2.0","id":3,"result":{"values":{"level":0.18}}}
```

`setValues` takes `{"values": {...}}`, `getState` answers `{"state": n}`,
and `setState` and `freeState` take `{"state": n}`. Errors use the JSON-RPC
codes: -32700 (not JSON), -32600 (not a request), -32601 (unknown method),
-32602 (bad params) and -32000 (the participant refused, with its message).

Limits (`COSIM_RPC_LIMITS`): a line is at most 1 MiB, and a longer one closes
the channel; at most 10,000 values in one call; 30 s to answer by default.
TCP is local only: the server listens on 127.0.0.1 (or ::1), refuses other
addresses, and serves one connection at a time unless told otherwise.

Two example participants speak the protocol with no openflow3d code, using
only their language's standard library: `examples/cosim/tank.py` (Python)
and `examples/cosim/tank-participant.mjs` (JavaScript). The tests run both
against the closed form (the Python one with `python3 -I`, when Python is
installed).

<!-- ts-prelude
import type { ScenarioSpec } from 'openflow3d';
import type { CosimModel } from 'openflow3d/cosim';
declare const model: CosimModel;
declare const scenario: ScenarioSpec;
-->

```ts
import { CoSimulation, SimParticipant } from 'openflow3d/cosim';
import { connectTcp, serveTcp, spawnParticipant } from 'openflow3d/cosim/node';

// openflow3d drives a participant in Python over its stdin and stdout.
const python = await spawnParticipant({ command: 'python3', args: ['-I', 'examples/cosim/tank.py'], name: 'tank' });

// Another tool drives openflow3d over local TCP: serve it on a port...
const server = await serveTcp(() => new SimParticipant({ model, scenario }), { port: 7001 });
// ...and connect from anything that writes JSON lines to 127.0.0.1:7001 (here, openflow3d itself).
const plant = await connectTcp({ port: 7001, name: 'plant' });
```

In-process, `linePair()` gives two connected channels, and
`serveParticipant(participant, channel)` with `remoteParticipant(channel)`
runs the whole protocol without a process or socket (useful in tests and in
a browser, where there is no TCP).

From the command line, `openflow3d cosim` serves a scenario as a
participant, on stdin and stdout or on a local port:

```sh
openflow3d cosim examples/cosim/curve-cell.json --model examples/cosim/curve-cell.cosim.json
openflow3d cosim examples/cosim/curve-cell.json --model examples/cosim/curve-cell.cosim.json --port 0
```

On stdio, stdout carries only the answers.

## FMI 3.0 modelDescription.xml

`modelDescriptionXml(model)` (or `openflow3d cosim ... --xml
modelDescription.xml`) writes a model description in the layout of FMI 3.0:
the `CoSimulation` element with the capability flags
(`canGetAndSetFMUState`, `mightReturnEarlyFromDoStep`,
`fixedInternalStepSize`), unit definitions, `Float64`, `Int64`, `Boolean`
and `String` variables with value references, causality, variability,
`initial` and start values, and the model structure (outputs and initial
unknowns). Each openflow3d variable's bind is written as a comment. The file
is deterministic (no date).

It describes the interface only: openflow3d is not packaged as an FMU
(FMU export is planned). Other tools' FMUs can be loaded and run, below.

## Binary FMUs

`loadFmu` (in `openflow3d/cosim/node`, Node only) loads another tool's
**co-simulation FMU** (FMI 2.0 or FMI 3.0) and gives a participant that a
`CoSimulation` couples to openflow3d like the tank, the topple check or a
participant in another process: connections, recording, Jacobi and
Gauss-Seidel, and rollback when the FMU can save its state.

```ts
import { CoSimulation, SimParticipant } from 'openflow3d/cosim';
import { loadFmu } from 'openflow3d/cosim/node';

// The FMU's binary is native code: say so explicitly.
const tank = await loadFmu('tank.fmu', { allowNativeCode: true, name: 'tank' });
console.log(tank.model.variables.map((v) => `${v.name} (${v.causality})`), tank.skipped);

const plant = new SimParticipant({ name: 'plant', model, scenario });
const co = new CoSimulation({
  participants: [plant, tank],
  connections: [{ from: 'plant.entered', to: 'tank.inflow' }],
  stepSize: 1,
  record: ['tank.level'],
});
await co.initialize(); // instantiate was done by loadFmu; this enters and exits initialisation
await co.run(600); // fmi2DoStep / fmi3DoStep at the master's time
await co.terminate(); // terminate, free the instance, unload the library, remove the unpacked folder
```

### Security: an FMU is a program

An FMU's binary is a shared library (`.so`, `.dylib`, `.dll`). Loading it
runs its code **inside this Node process, with all of the process's
rights**: it can read and write your files, open network connections and
read the process's memory, and nothing sandboxes it. A crash in it ends the
process. So `loadFmu` refuses unless the call says
`{ allowNativeCode: true }`, and the error says why.

Load only FMUs you would run as a program: from a tool and a source you
trust. For one you are less sure of, run it in a separate process or
container you can stop and that holds nothing else, and couple to it over
JSON-RPC (`serveStdio` in that process, `spawnParticipant` here). The zip
is checked before anything is written: paths that leave the folder (`..`,
absolute paths, drive letters, backslashes), symbolic links, encryption,
ZIP64 and more than 1 GiB unpacked (`maxUnpackedBytes`) are refused, and
modelDescription.xml with a document type declaration is refused (so no
entity can expand). An `.fmu` file is unpacked into a new folder under the
system's temporary folder, removed at `terminate` (or `close()`), unless
`keepUnpacked` is set. These checks guard the unpacking, not the binary.

### Install: koffi, an optional package

Calling an FMU's C functions needs a foreign function interface. openflow3d
uses [koffi](https://koffi.dev/) (MIT licence), an **optional peer
dependency**: openflow3d does not install it and runs without it, and
nothing in a page script or another entry point refers to it. Install it
beside openflow3d when you load FMUs:

```sh
npm install koffi@3.5.1
```

Any version `>=3.5.0 <4.0.0` is accepted (`KOFFI_RANGE`; 3.5.1 is the
tested one, `KOFFI_VERSION`). koffi ships prebuilt binaries, so no compiler
is needed: npm installs the main package (about 2 MB, no native code) and
the one package for your platform (1.5 to 4 MB). Without it, `loadFmu`
stops with `FmuRuntimeMissingError` and the command above; a koffi outside
the range, or one missing a function openflow3d calls, gives
`FmuRuntimeVersionError`. koffi is loaded with `import()` the first time an
FMU is opened. To use another FFI layer, pass it as the `runtime` option
(the `FmuRuntime` interface, `src/cosim/fmu-native.ts`).

### Platforms

`loadFmu` looks for `binaries/<platform>/<modelIdentifier><extension>`:

| Node (`process.platform`, `process.arch`) | FMI 3.0 folder | FMI 2.0 folder | Extension | koffi prebuild |
|---|---|---|---|---|
| macOS on Apple silicon (`darwin`, `arm64`) | `aarch64-darwin` | `darwin64`, then `aarch64-darwin` | `.dylib` | yes |
| macOS on Intel (`darwin`, `x64`) | `x86_64-darwin` | `darwin64`, then `x86_64-darwin` | `.dylib` | yes |
| Linux x86-64 (`linux`, `x64`) | `x86_64-linux` | `linux64`, then `x86_64-linux` | `.so` | yes |
| Linux ARM64 (`linux`, `arm64`) | `aarch64-linux` | `aarch64-linux` (FMI 2.0 names none) | `.so` | yes |
| Windows x64 (`win32`, `x64`) | `x86_64-windows` | `win64`, then `x86_64-windows` | `.dll` | yes |
| Windows ARM64 (`win32`, `arm64`) | `aarch64-windows` | `aarch64-windows` (FMI 2.0 names none) | `.dll` | yes |

32-bit processes are refused. An FMU without a binary for this platform is
refused with the folders it has (and a hint when it has `sources/`: build
the binary first with the FMU's tool or a C compiler). The binary must match
the process's architecture: an x86-64 FMU does not load in an arm64 Node.

### What is shared

By default the FMU's inputs, outputs and parameters become the participant's
variables; `variables: ['name', ...]` picks FMU variables instead (locals
and calculated parameters named there are read as outputs). FMI 2.0 `Real`
and FMI 3.0 `Float64` and `Float32` are `Float64`; `Integer`, `Enumeration`
and FMI 3.0 `Int8` to `UInt64` are `Int64` (a value outside the FMU's own
range is refused when set, and Int64 values must stay within ±2^53);
`Boolean` is `Boolean`. Units come from the variable or its declared type.
A name that is not a valid co-simulation name (`der(x)`, a space) is made
safe and listed in `fmu.renamed`; variables that cannot be passed are in
`fmu.skipped` with why. `fmu.description` is the whole modelDescription.xml
as read (`parseFmuModelDescription`, in `openflow3d/cosim`, reads one
without loading anything).

How the calls map:

| Participant | FMI 2.0 | FMI 3.0 |
|---|---|---|
| `loadFmu` | `fmi2Instantiate` (co-simulation; memory callbacks given) | `fmi3InstantiateCoSimulation` (no event mode, no early return) |
| `setValues` | `fmi2SetReal`, `fmi2SetInteger` or `fmi2SetBoolean`, one call per variable | `fmi3SetFloat64` and the others, one call per variable |
| `enterInitializationMode(start, stop)` | `fmi2SetupExperiment`, `fmi2EnterInitializationMode` | `fmi3EnterInitializationMode` |
| `exitInitializationMode` | `fmi2ExitInitializationMode` | `fmi3ExitInitializationMode` |
| outputs, after each call that can change them | `fmi2GetReal` and the others, one call per type | `fmi3GetFloat64` and the others |
| `doStep(t, h)` | `fmi2DoStep(t, h)` | `fmi3DoStep(t, h)` |
| `getState`, `setState`, `freeState` | `fmi2GetFMUstate` and the others | `fmi3GetFMUState` and the others |
| `terminate` | `fmi2Terminate`, `fmi2FreeInstance` | `fmi3Terminate`, `fmi3FreeInstance` |

An FMI status of Error or Fatal throws a `CosimError` with the last messages
the FMU logged (the last 20 are in `fmu.log`; `onLog` gets every one, and
`loggingOn: true` asks the FMU for more). After Fatal the FMU is not called
again, not even to free it. A Discard from `doStep` ends the run
(`terminateSimulation`) at the time the FMU reached.

### Limits

- **Co-simulation only.** A model-exchange FMU (one that needs openflow3d to
  integrate its equations) is refused; export a co-simulation FMU from the
  tool instead. FMI 1.0 is refused.
- Not passed: `String`, FMI 3.0 `Binary`, `Clock` and array variables,
  structural parameters, the independent variable (time is the master's).
- FMI 3.0 event mode, early return, intermediate updates and scheduled
  execution are not used; the FMU never returns early, so put it after any
  participant that can.
- `canHandleVariableCommunicationStepSize="false"`: the FMU is held to its
  first step size, and a different one throws; give the master a step that
  divides the run and leave `eventAware` off.
- FMI 2.0 log messages are shown as given: their printf-style arguments are
  not filled in. Calls from the FMU on other threads are not supported.
- Asynchronous FMI 2.0 steps (`fmi2Pending`) are not supported. Serialized
  FMU states are not used.
- Tested with FMI 2.0 and FMI 3.0 FMUs compiled from C in the tests
  (`test/fixtures/fmu/`; run on macOS arm64, and wherever the tests find `cc` and koffi), not yet with an FMU
  exported by a modelling tool.

To run the test suite's check against an FMU of your own, set
`OPENFLOW3D_TEST_FMU` to its `.fmu` file (or unpacked folder) and run
`npx vitest run test/cosim-fmu.test.ts`: it loads, initialises, steps it up
to ten times over its default experiment and terminates it.

## Physics where it matters: the curve cell

Physics stays out of the flow engine by design: openflow3d moves loads along
conveyors and paths, and does not simulate forces, contacts or friction. Some
questions do need a little physics, such as whether a tall carton tips over
on a tight curve. Those are answered beside the flow simulation, by a
participant that checks the loads openflow3d tells it about.

The example cell (`examples/cosim/curve-cell.json`, invented figures):
cartons run along a 6 m infeed, round a 90° curve of 0.8 m radius and leave.
Two in three are low (0.4 × 0.4 × 0.3 m), one in three tall and narrow
(0.4 m long, 0.3 m wide, 0.7 m high). Its model description
(`examples/cosim/curve-cell.cosim.json`) shares the cartons that enter the
infeed and the curve (count, width, height, and the curve's speed then), the
curve's radius, and takes the curve's speed as an input.

`ToppleCheck` is the participant. Each carton that reaches the curve is
checked at the speed it met it; each carton seen on the infeed sets a
recommended speed for the curve until it has gone round. Fed back to the
curve's speed, that recommendation slows the curve only for the cartons that
need it.

```ts run
import { ToppleCheck, type CosimModel } from 'openflow3d/cosim';
// (CoSimulation and SimParticipant are imported in the quick start above.)

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const read = (f: string) => JSON.parse(readFileSync(f, 'utf8'));
const scenario = read('examples/cosim/curve-cell.json');
const cell: CosimModel = read('examples/cosim/curve-cell.cosim.json');

async function run(curveSpeed: number, feedback: boolean) {
  const model = { ...cell, variables: cell.variables.map((v) => (v.name === 'curve.speed' ? { ...v, start: curveSpeed } : v)) };
  const plant = new SimParticipant({ name: 'plant', model, scenario });
  const radius = plant.getValues(['curve.radius'])['curve.radius'] as number;
  const check = new ToppleCheck('topple', { place: { kind: 'curve', radius }, nominalSpeed: curveSpeed });
  const wire = (a: string, b: string) => ({ from: `plant.${a}`, to: `topple.${b}` });
  const connections = [
    wire('curve.entered', 'entered'),
    wire('curve.lastWidth', 'width'),
    wire('curve.lastHeight', 'height'),
    wire('curve.lastSpeed', 'speed'),
    wire('infeed.entered', 'aheadEntered'),
    wire('infeed.lastWidth', 'aheadWidth'),
    wire('infeed.lastHeight', 'aheadHeight'),
  ];
  if (feedback) connections.push({ from: 'topple.recommendedSpeed', to: 'plant.curve.speed' });
  // openflow3d first: it returns early as each carton arrives, so nothing needs rolling back.
  const co = new CoSimulation({ participants: [plant, check], connections, stepSize: 1, eventAware: true });
  await co.initialize();
  await co.run(600);
  const out = await co.get(['topple.checked', 'topple.toppled', 'plant.out.consumed']);
  await co.terminate();
  return out;
}

const fast = await run(2, false);
const slow = await run(1.5, false);
const fed = await run(2, true);
console.log({ fast, slow, fed });
if (!((fast['topple.toppled'] as number) > 0)) throw new Error('2 m/s should tip the tall cartons');
if (slow['topple.toppled'] !== 0 || fed['topple.toppled'] !== 0) throw new Error('1.5 m/s, and 2 m/s slowed by the check, should tip none');
```

In ten minutes, 134 cartons reach the curve. At 2 m/s, all 34 tall ones
would tip. At 1.5 m/s none do. At 2 m/s with the check's recommendation fed
back, none do either: the curve runs at 1.65 m/s for a tall carton and at
1.95 m/s otherwise (0.9 of each carton's highest safe speed; see below).
`node examples/cosim/physics-cell.mjs` prints the same three runs.

### The rule of thumb and its assumptions

`toppleCheck` treats a carton as a rigid box standing on a flat, level belt,
pushed sideways by an acceleration `a`:

- on a curve of radius `r` at speed `v`: `a = v² / r`;
- at a divert that turns it by angle `θ` while pushing for `τ` seconds:
  `a = v · sin θ / τ`.

It tips over its outer bottom edge when `a / g > (w / 2) / h_cg`, and it
slides when `a / g > μ`, whichever limit is lower: a box that slides first
cannot tip, because friction caps the sideways force at `μ · m · g`. `w` is
the width across the direction of travel, `h_cg` the height of its centre of
gravity (half its height unless given), `μ` the friction coefficient
(default 0.6) and `g` 9.80665 m/s². The highest safe speed on a curve is
`√(r · g · min(μ, w / 2h_cg))`.

Assumptions, stated plainly:

- it is **quasi-static**: no rocking, bounce or shock, no time for the box
  to tip (it tips as soon as the limit is passed);
- the box is **rigid and evenly filled**, unless `cogHeight` is given; soft,
  bulging or part-filled cartons and loose contents behave differently;
- the surface is **flat and level**, with **no side guides**: a rail at the
  outside of a curve holds boxes up and changes the answer;
- the friction coefficient of 0.6, the curve, the divert angle and push time
  and the 0.9 safety factor in the example are **assumptions**, not
  measurements;
- the recommended speed for a box seen ahead is kept until that box reaches
  the curve (it is known by its count, so loads must go through in order with
  none joining or leaving in between) and `hold` seconds more (default 2).

It is a first screen, to find the speeds and loads worth a closer look. Real
validation needs a physics tool (a rigid-body or multibody simulation with
the real conveyor, guides and boxes) or tests on the line.

## API

| Export | What it is |
|---|---|
| `SimParticipant`, `trackBendRadius` | openflow3d as a participant |
| `CoSimulation` | the master (Jacobi, Gauss-Seidel, event-aware) |
| `ParticipantBase`, `CosimParticipant`, `CosimError`, `stepDone` | write your own participant |
| `validateCosimModel`, `assertCosimModel`, `cosimModelJsonSchema`, `BIND_FIELDS`, `COSIM_LIMITS` | model descriptions |
| `serveParticipant`, `remoteParticipant`, `RemoteParticipant`, `linePair`, `LineDecoder`, `COSIM_RPC_LIMITS`, `COSIM_METHODS`, `RPC_ERRORS` | JSON-RPC over any line channel |
| `modelDescriptionXml` | FMI 3.0 modelDescription.xml |
| `parseFmuModelDescription`, `fmuCosimModel`, `fmuPlatform`, `cosimTypeOf`, `FmuError` | an FMU's modelDescription.xml (FMI 2.0 and 3.0) read, and as a model description |
| `TankParticipant`, `tankModel` | the reference tank |
| `ToppleCheck`, `toppleCheck`, `toppleModel`, `GRAVITY` | the physics check |
| `openflow3d/cosim/node`: `spawnParticipant`, `serveTcp`, `connectTcp`, `serveStdio`, `stdioChannel`, `streamChannel` | stdio, child process and local TCP (Node only) |
| `openflow3d/cosim/node`: `loadFmu`, `FmuParticipant`, `koffiRuntime`, `loadKoffi`, `KOFFI_VERSION`, `KOFFI_RANGE`, `FmuRuntimeMissingError`, `FmuRuntimeVersionError`, the `FmuRuntime` interface | binary FMUs (Node only; optional package koffi) |
