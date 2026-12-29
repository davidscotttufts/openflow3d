# Rigs

A model of a lift has a carriage that goes up and down. A model of a dock has a
door that opens. A **rig** is a small file beside the model that says which
named parts move, how, and what drives them.

It is in `openflow3d/rig`. It is experimental: it may change in a minor release.
It has no DOM and no three.js, runs in Node and in the browser, and is in no
page script. Putting a pose on three.js objects is a second entry,
`openflow3d/rig/three`.

The rig names parts by their **names in the model**, not by their place in the
file. So a new revision of the model keeps its rig, as long as the parts keep
their names.

## The file

```json
{
  "$schema": "https://github.com/davidscotttufts/openflow3d/schema/rig-v1.json",
  "rig": 1,
  "title": "Two-stage mast",
  "model": "mast.glb",
  "joints": [
    {
      "id": "inner",
      "part": "InnerMast",
      "type": "prismatic",
      "axis": [0, 1, 0],
      "limits": { "min": 0, "max": 2, "speed": 0.5 },
      "driver": { "type": "signal", "signal": "lift.height", "scale": 0.5 }
    },
    {
      "id": "carriage",
      "part": "Carriage",
      "parent": "inner",
      "type": "prismatic",
      "axis": [0, 1, 0],
      "limits": { "min": 0, "max": 2 },
      "driver": { "type": "signal", "signal": "lift.height", "scale": 0.5 }
    },
    { "id": "forks", "part": "Forks", "parent": "carriage", "type": "fixed" }
  ]
}
```

Lengths are metres and angles are degrees, as in the rest of the library. The
schema is [`schema/rig-v1.json`](../schema/rig-v1.json).

### Joints

| Field | What it is |
|---|---|
| `id` | Unique in the file. Letters, digits, `_` and `-`. |
| `part` | The node's name in the model. Where a name repeats, a list of names from an ancestor down to the part: `["Left", "Door"]`. Each name is inside the one before, not necessarily directly. One joint to a part. |
| `parent` | The id of the joint this part rides on. |
| `type` | `prismatic`, `revolute`, `continuous` or `fixed`. |
| `axis` | The direction to slide along or turn about. Any length but zero. |
| `origin` | A point the axis of a turning joint passes through. Default `[0, 0, 0]`. |
| `limits` | `min` and `max` of the value, and `speed`, the fastest it should move in a second. |
| `rest` | The value the joint has in the model as it was made. Default 0. |
| `driver` | What gives the joint its value. |

| Type | Moves | Value |
|---|---|---|
| `prismatic` | Slides along the axis | metres |
| `revolute` | Turns about the axis, between limits | degrees |
| `continuous` | Turns about the axis without end stops (a wheel, a fan) | degrees |
| `fixed` | Does not move. It only rides on its parent | none |

**Coordinates.** `axis` and `origin` are in the coordinates of the part's
parent node in the model: the same coordinates the part's own position is in.
A turn is right-handed: with the axis pointing at you, a positive angle turns
anticlockwise.

**Rest.** A joint moves its part by the difference from `rest`. A model made
with its door half open has `"rest": 45`, and the value 45 leaves it as it is.

**Parent.** Say which joint a part rides on, whatever the model looks like
inside. Some models nest the carriage inside the mast. Others, from CAD, lay
every part side by side. The rig is the same for both; see "On three.js
objects" below.

**Speed.** `limits.speed` is not enforced. A pose is a function of the time
alone and remembers nothing, so it cannot slow a joint down. `rigWarnings`
reports keys that ask for more.

### Drivers

| Driver | Gives |
|---|---|
| `{ "type": "constant", "value": 1.2 }` | Always that value. |
| `{ "type": "keys", "keys": [[0, 0], [2, 90]], "curve": "linear", "loop": 6 }` | A keyframed track of `[seconds, value]` pairs. Between two keys it is a straight line, or with `"curve": "step"` it holds until the next key. Outside the keys the nearest one holds. `loop` repeats it. |
| `{ "type": "signal", "signal": "lift.height", "scale": 0.5, "offset": 0, "min": 0, "max": 2 }` | A named number the caller supplies: `signal × scale + offset`, then kept inside `min` to `max`. |
| `{ "type": "path", "points": [[0, 0, 0], [0, 2, 0], [3, 2, 0]], "from": { … } }` | For a prismatic joint: the part moves along the polyline instead of along an axis. `from` is a constant, keys or a signal that gives the distance along it in metres. |

A joint with no driver stays at rest. So does a joint whose signal was not
given; the pose's `missing` names the signal. A signal whose scaled value is
not a finite number (a `scale` of 1e308, say) counts as not given. A driver
never gives infinity.

## Checking a rig

`validateRig(json)` returns every problem with the path to the field. An empty
list means the rig is valid. It refuses, among other things:

- two joints with one id, and two joints on one part;
- a `parent` that is not a joint of the file, with the nearest id;
- joints that ride on each other in a ring (`a → b → a`);
- a `rest` outside the limits, a `min` over a `max`;
- a `rest` that is not on the joint's path (under 0, or over the path's length);
- an axis, limits or a driver on a fixed joint.

`rigWarnings(rig)` is apart from that. It lists what works but is probably not
meant: a constant or a key outside the joint's limits, and keys faster than
`limits.speed`. A rig with warnings is valid.

`checkRig(rig, partNames)` checks a rig against a model. It takes a plain list
of the model's node names, so it needs no 3D library. It reports a part that
is missing, with the nearest name, and a name that fits more than one node.

```ts run
import { checkRig, rigWarnings, validateRig, type Rig } from 'openflow3d/rig';

const rig: Rig = {
  rig: 1,
  joints: [
    { id: 'inner', part: 'InnerMast', type: 'prismatic', axis: [0, 1, 0], limits: { min: 0, max: 2 }, driver: { type: 'signal', signal: 'lift.height', scale: 0.5 } },
    { id: 'carriage', part: 'Carriage', parent: 'inner', type: 'prismatic', axis: [0, 1, 0], limits: { min: 0, max: 2 }, driver: { type: 'signal', signal: 'lift.height', scale: 0.5 } },
  ],
};
console.log(validateRig(rig)); // []
console.log(rigWarnings(rig)); // []

// The node names of a new revision of the model, where a part was renamed.
const issues = checkRig(rig, ['Base', 'OuterMast', 'InnerMast', 'Cariage']);
console.log(issues[0]?.message); // the model has no node "Carriage" (did you mean "Cariage"?)
if (issues.length !== 1 || issues[0]!.suggestion !== 'Cariage') throw new Error('expected the renamed part to be found');
```

Give each name as a list, the names from the root down to the node, where the
rig uses part paths. `partPaths(object3d)` in `openflow3d/rig/three` makes that
list from a three.js object.

### Names after loading

three.js renames nodes when it loads a model. White space becomes `_`, the
characters `[ ] . : /` are dropped, and a repeated name gets `_1`, `_2`. So
`Door.001` in the file is `Door001` on the loaded object, `Lift Carriage` is
`Lift_Carriage`, and the second `Wheel` is `Wheel_1`.

A rig can use the names as the model file has them. This is how they are
matched:

- GLTFLoader keeps the file's own name in `userData.name`. `partPaths` and
  `applyRig` use that name when it is there, and the object's `name`
  otherwise. So both wheels are still `Wheel`, and a path of names tells them
  apart: `["Front Axle", "Wheel"]` and `["Rear Axle", "Wheel"]`. `Wheel_1` is
  the loader's own invention and is not a name to write in a rig.
- Names are compared exactly first. Only when nothing matches exactly are they
  compared as three.js keeps them (`sanitizePartName`, the same rule as
  three's `PropertyBinding.sanitizeNodeName`). So `Door001` in a rig finds
  `Door.001` in the model, and the other way round.
- An exact match wins. When two nodes are the same only after that rule
  (`Door.001` and `Door:001`, asked for as `Door/001`), the part is ambiguous:
  `checkRig` reports it and `applyRig` skips the joint. Neither picks one.

`checkRig` and `applyRig` use the same look-up, so they agree on the same
model. A loader other than GLTFLoader may not keep the file's names; then
write the names as the loaded objects have them.

### Limits

A rig holds at most 1,000 joints. A keys driver holds at most 10,000 keys, a
path 10,000 points, a part path 32 names. A name is at most 200 characters and
a note 10,000. These are `RIG_LIMITS`, and the schema has the same caps. A list
over its limit is one issue; it is not looked into.

## A pose

`evaluateRig(rig, { t, signals, values })` gives the rig at one moment:

- `joints`: every joint, a parent always before the joints that ride on it.
  Each has its `value` (inside its limits), `wanted` (what the driver asked
  for), and the move of its part.
- `missing`: signals a driver names that were not given.

It is a pure function. The same rig, time and signals give the same pose, in
any order of calls, and the order of the joints in the file changes no joint's
result. Nothing is remembered between calls. `t` must be a finite number.

`clampedJoints(pose)` lists the joints a limit stopped, with what was asked and
which end stopped it. `jointValues(pose)` is the values by id.

```ts run
import { clampedJoints, evaluateRig, jointValues } from 'openflow3d/rig';

// The mast above with the forks 3 m up: each stage does half.
const pose = evaluateRig(rig, { signals: { 'lift.height': 3 } });
console.log(jointValues(pose)); // { inner: 1.5, carriage: 1.5 }
console.log(pose.joints[1]!.translation); // [ 0, 1.5, 0 ]: the carriage on the inner mast
console.log(pose.joints[1]!.total.translation); // [ 0, 3, 0 ]: the carriage in all

// 5 m is more than the two stages have.
const high = evaluateRig(rig, { signals: { 'lift.height': 5 } });
console.log(clampedJoints(high));
// [ { id: 'inner', wanted: 2.5, value: 2, limit: 'max' }, { id: 'carriage', wanted: 2.5, value: 2, limit: 'max' } ]
if (pose.joints[1]!.total.translation[1] !== 3 || clampedJoints(high).length !== 2) throw new Error('unexpected pose');
```

**The move of a part** is a turn and then a shift: `quaternion` (`[x, y, z, w]`,
as glTF and three.js have it) and `translation`. It is the move from where the
model has the part, in the coordinates of the part's parent node. There are two
of them:

- `translation` and `quaternion`: what this joint alone does. Use them when
  the model nests its parts as the rig does.
- `total`: the same with the move of every joint it rides on. Use it when the
  model's parts lie side by side.

**`values`** gives a joint's value from outside, by joint id, in place of its
driver. Limits still apply. An editor's slider uses it.

## What can drive a joint

A signal is any number with a name. Your code can supply anything. For a
simulation, `simulationSignals(sim)` reads what the engine already offers, and
changes nothing:

```ts run
import { Simulation, VerticalLift, vec3 } from 'openflow3d';
import { simulationSignals } from 'openflow3d/rig';

const sim = new Simulation({ seed: 1 });
new VerticalLift(sim, { id: 'lift', position: vec3(0, 0, 0), levels: [1, 4] });

const signals = simulationSignals(sim);
console.log(signals); // { time: 0, 'lift.height': 1, 'lift.loads': 0, 'lift.down': 0 }
const now = evaluateRig(rig, { t: sim.time, signals });
console.log(jointValues(now)); // { inner: 0.5, carriage: 0.5 }
if (now.missing.length || jointValues(now).inner !== 0.5) throw new Error('expected the lift to drive the mast');
```

Each signal is `<node id>.<name>`. `time` is the simulation's time in seconds.

| Equipment | Signals |
|---|---|
| Vertical lift | `height` (carriage floor above the lift's position, m), `loads` (on the carriage), `down` |
| Storage aisle | `lift<i>.height` (m), `lift<i>.down`, `shuttle<i>.x` (level i's shuttle along the aisle, m), `down`; the shuttle's arms: `shuttle<i>.reach` (m across the aisle, + to the right, − to the left, 0 when in), `shuttle<i>.extension` (0 to 1), `shuttle<i>.handling`, `shuttle<i>.estimate` |
| Truck dock | `truck` (0 no truck, 1 at the door, between while it moves), `docked`, `yard`, `loads`, `down`; `door` (0 shut to 1 open), `leveller`, `phase` (0 no truck, 1 backing up, 2 at the door, 3 pulling away), `estimate` |
| Palletizer | `placing` (0 to 1 through placing the current case), `stack` (cases on the pallet), `down` |
| Station | `occupancy`, `open`, `down` |
| Workstation | `picking`, `holding`, `sources` and `orders` (loads at each port), `down`; the pick of one unit: `pickPhase` (0 idle, 1 reach, 2 grip, 3 lift, 4 place), `pickProgress` (0 to 1 through the phase), `pickCycle` (0 to 1 through the unit), `pickUnit`, `pickUnits`, `estimate` |
| Loop sorter | `fill` (share of carriers loaded), `travel` (carrier 0 along the loop, m), `down`; `carrier<i>.discharge` (−1 to 1: + to the right of travel, − to the left), `carrier<i>.tilt` (degrees, 30 at full discharge, 0 for a cross-belt), `estimate` |
| Fleet | `vehicle<i>.x`, `.y`, `.z` (m), `.yaw` (degrees), `.loaded`, `.down`; `.fork` (fork tops or load deck above the vehicle's floor position, m), `.forkPhase` (0 still, 1 going to the pick or put level, 2 at it, 3 coming back), `.handling` (0 to 1 through loading or unloading), `.estimate` |
| Stacker crane (`openflow3d/equipment-extra`) | `x` (along the aisle, m), `height` (m), `down`; the forks: `reach` (m, signed by side), `extension` (0 to 1), `handling`, `estimate` |

Flags are 1 or 0. `equipmentSignals(node, time)` gives one node's signals
without the id in front, and `RIG_EQUIPMENT_SIGNALS` is this table as data.

A workstation is not a node of the simulation: its two ports are. Its signals
are under the workstation's own id (`ws.picking`), found through the ports.

Each row is tested against a small run (`test/rig-signals.test.ts`,
`test/rig-pose-signals.test.ts`): the values are finite, stay in range and
change while the equipment works. Ranges: `truck`, `placing`, `fill`, `door`,
`extension`, `handling`, `pickProgress` and `pickCycle` are 0 to 1; `travel`
is 0 to the loop's length; heights and positions stay inside the equipment;
`yaw` and `tilt` are in degrees; counts are whole numbers from 0 to the
capacity.

### Moving parts, and which figures are estimates

The signals after the semicolon in each row come from the engine's
`equipmentPose(sim, id)` ([equipment.md](equipment.md), "Equipment pose
state"): forks, doors, trays, load arms and the picking cycle. They are read
at the simulation's own time. Two things differ from the pose record: a tilt
is in degrees here (the record has radians, a rig turns in degrees), and a
phase is a number, so that a driver can read it.

Some of these the engine computes. Others it does not: it times a phase (a
handling time, a manoeuvre) and the motion inside the phase is an estimate, a
shape laid over that time. A picture made from an estimate shows when
something happens and roughly how, not a measured motion. Which is which:

| Signal | Estimate? |
|---|---|
| `vehicle<i>.fork`, `.forkPhase` | While the vehicle loads or unloads (`vehicle<i>.estimate` is 1): the forks go to the pick or put level in the first 40% of the handling time, stay 20%, and come back in the last 40%. While driving or standing the height is the fleet's carrying height, a set figure |
| `vehicle<i>.handling` | No: the share of the handling time gone |
| Dock `door` | Always. The engine does not time a door: it opens over the last 5 s of the truck's arrival (or half the manoeuvre, if that is shorter) and shuts over the same time as the truck leaves |
| Dock `leveller`, `phase`, `truck` | No |
| Sorter `carrier<i>.discharge`, `.tilt` | Always. The engine hands a load to its chute in one step; the motion is laid over the second after it |
| `shuttle<i>.reach`, `.extension` | No (`shuttle<i>.estimate` is 0): the arms follow the load as the engine moves it between the deck and a slot. The empty strokes are not timed, so the arms are in at once after a put and start out at a pick |
| Stacker crane `reach`, `extension` | Always: a stroke out and back laid over the handling time |
| Workstation `pickPhase`, `pickProgress`, `pickCycle`, `pickUnit` | Always: the engine times a pick as one block, split here evenly by unit and then 35% reach, 15% grip, 15% lift, 35% place |
| Workstation `pickUnits` | No |

A host can tell them apart in three ways. Each record has an `estimate`
signal that is 1 while its figures are estimates. `estimatedSignals(sim)`
lists the names that are estimates now. `RIG_ESTIMATED_SIGNALS` is the table
above as data: each signal that can be an estimate, with the flag that says
when.

```ts run
import { Fleet, equipmentPose, vec3 as v3 } from 'openflow3d';
import { estimatedSignals, poseSignals, simulationSignals as readSignals } from 'openflow3d/rig';

const yard = new Simulation({ seed: 1 });
new Fleet(yard, { id: 'trucks', kind: 'forklift', waypoints: { a: v3(0, 0, 0), b: v3(10, 0, 0) }, lanes: [['a', 'b']], vehicles: 1 });

const read = readSignals(yard);
console.log(read['trucks.vehicle0.fork'], read['trucks.vehicle0.estimate']); // 0.15 0: standing, at the carrying height
console.log(estimatedSignals(yard)); // []: nothing is being handled
// One vehicle on its own, from its pose record:
console.log(poseSignals(equipmentPose(yard, 'trucks/vehicle/0')).signals); // { fork: 0.15, forkPhase: 0, handling: 0, estimate: 0 }
if (read['trucks.vehicle0.fork'] !== 0.15 || estimatedSignals(yard).length) throw new Error('expected a standing forklift at its carrying height');
```

A mast that follows the forks is one joint:

```json
{ "id": "carriage", "part": "Carriage", "type": "prismatic", "axis": [0, 1, 0],
  "limits": { "min": 0, "max": 3 },
  "driver": { "type": "signal", "signal": "trucks.vehicle0.fork" } }
```

and a tray that tilts is a `revolute` joint about the direction of travel
driven by `sorter.carrier<i>.tilt`, which is already in degrees.

The old signals and the pose signals agree where they describe the same
thing, and the tests check it on real runs: `docked` is `leveller` and is 1
exactly in `phase` 2; `truck`, `shuttle<i>.x`, `lift<i>.height` and the
stacker crane's `x` and `height` equal the pose's; `picking` is 1 exactly
while `pickPhase` is not 0.

A loop sorter has two signals for every carrier. For a sorter of several
hundred carriers, read only the node you draw: `equipmentSignals(node, time)`,
or `poseSignals(equipmentPose(sim, id))`.

### What the engine does not offer

These have no figure in the engine, so no signal. A rig can still move them
from keys, or from a signal your own code works out.

- **A robot's joint angles at a workstation.** The pick phases say when the
  arm reaches, grips, lifts and places, as an estimate. The engine computes no
  joint angles. `openflow3d/kinematics` works arm joints out on its own; drive
  it with the phases and give its angles as signals.
- **A dock leveller's angle.** `leveller` says whether it is out, not how far.
- **A shuttle's empty arm strokes**, as above.
- **Rollers, belts and wheels turning.** A track has a speed. A `continuous`
  joint driven by `time` with a `scale` of degrees a second will turn one.
- **A station's or a palletizer's tool.** Only `placing`, the progress of one
  case, is known.

### Timelines

A timeline of keyframed values (`openflow3d/timeline`, proposed separately) is
not used here. The two meet at `values` and `signals`: a timeline track whose
address is `rig:<name>.<joint id>` gives a number, and that number goes in
`values` under the joint's id. A rig's own `keys` driver is for a motion that
belongs to the model, like a door that always opens the same way.

## On three.js objects

`openflow3d/rig/three` puts a pose on a model:

```ts run
import { Group, Object3D } from 'three';
import { applyRig, partPaths, restoreRig } from 'openflow3d/rig/three';

// A model: here three named parts side by side. Yours comes from GLTFLoader.
const model = new Group();
for (const name of ['OuterMast', 'InnerMast', 'Carriage']) {
  const part = new Object3D();
  part.name = name;
  model.add(part);
}

console.log(checkRig(rig, partPaths(model))); // []
const skipped = applyRig(model, evaluateRig(rig, { signals: { 'lift.height': 3 } }));
console.log(skipped); // []
console.log(model.getObjectByName('Carriage')!.position.y); // 3
restoreRig(model); // every part back where the model had it
if (model.getObjectByName('Carriage')!.position.y !== 0) throw new Error('expected the carriage back at rest');
```
- `applyRig(object3d, pose)` finds each part by its name among the object's
  descendants. The first time it moves a part it remembers the part's position,
  rotation and scale. Every later pose starts from those, so applying a pose
  twice is the same as applying it once.
- A part that rides on another joint follows it however the model is built:
  nested under its parent's part, or beside it. So one rig serves both a
  hand-made model and a flat CAD export.
- It returns the ids of joints it skipped: a part that is not there, or a name
  that fits more than one node. `checkRig` says which.
- `restoreRig(object3d)` puts every part back and forgets the model. Call it
  before you change the model's nodes.

### Models drawn as instances

A model drawn many times as instanced meshes (one `InstancedMesh` per mesh of
the model) has no named parts per copy, so `applyRig` on the instanced meshes
finds nothing. `applyRigInstance` poses one copy at a time: it puts the copy's
pose on the model as made (the template, which is not drawn) and writes each
part's matrix, after where the copy stands, into that copy's instance.
`instancedParts(template, count)` makes the instanced meshes from the template.

```ts run
import { BoxGeometry, Matrix4, Mesh, MeshBasicMaterial } from 'three';
import { applyRigInstance, instancedParts } from 'openflow3d/rig/three';

// The template: the model as made, with a part named "Carriage" (the rig above lifts it by lift.height).
const template = new Group();
const carriage = new Mesh(new BoxGeometry(), new MeshBasicMaterial());
carriage.name = 'Carriage';
template.add(carriage);

const parts = instancedParts(template, 3); // add parts.map((p) => p.mesh) to the scene
for (let i = 0; i < 3; i++) {
  const copyPose = evaluateRig(rig, { signals: { 'lift.height': i } }); // each copy's own signals
  applyRigInstance(template, copyPose, parts, i, new Matrix4().makeTranslation(4 * i, 0, 0));
}
const at2 = new Matrix4();
parts[0]!.mesh.getMatrixAt(2, at2);
console.log(at2.elements[12], at2.elements[13]); // 8 1 (the carriage rises half the lift height)
```

Each call starts from the template at rest, so a copy's matrices depend only
on its pose and where it stands. The view's own instanced slots (loads,
shuttles and lifts of an aisle) are not rigged by the view; draw those copies
yourself to rig them.

It is in no page script: import it in your own code.

## API

| Function | What it does |
|---|---|
| `validateRig(json)`, `assertRig(json)` | Every problem with a rig, with JSON paths; or a `RigError` |
| `rigWarnings(rig)` | What works but is probably not meant |
| `checkRig(rig, partNames)`, `resolvePart(part, names)` | A rig against a model's node names |
| `evaluateRig(rig, { t, signals, values })` | The pose at one moment |
| `clampedJoints(pose)`, `jointValues(pose)` | The joints a limit stopped; the values by id |
| `simulationSignals(sim)`, `equipmentSignals(node, time)` | Signals from a simulation |
| `poseSignals(pose)`, `estimatedSignals(sim)`, `RIG_ESTIMATED_SIGNALS` | Signals from an equipment pose; which signals are estimates |
| `keysValue`, `pathPoint`, `pathLength`, `driverValue`, `signalValue` | The drivers on their own |
| `axisAngle`, `rotate`, `mulQuat`, `composeTransforms` | The rotations a pose is made with |
| `RIG_LIMITS`, `RIG_JOINT_TYPES`, `RIG_DRIVER_TYPES`, `RIG_EQUIPMENT_SIGNALS`, `rigJsonSchema` | The caps, the names, the schema |
| `applyRig`, `restoreRig`, `partPaths` (`openflow3d/rig/three`) | A pose on three.js objects |
| `applyRigInstance`, `instancedParts` (`openflow3d/rig/three`) | A pose on one copy of a model drawn as instances |
