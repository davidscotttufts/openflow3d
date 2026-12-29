# Robot arms: kinematics and move times

`openflow3d/kinematics` works out how long a six-axis robot arm takes to move,
from its geometry and joint limits, rather than from a guessed time. It gives:

- forward kinematics: where the tool is for a set of joint angles;
- inverse kinematics: the joint angles that put the tool at a pose, inside the
  joint limits, nearest the arm's current angles;
- timed moves: joint moves where every joint starts and stops together, and
  straight-line tool moves, each with its time and a sampled trajectory;
- a pick-and-place cycle (approach, descend, grip, lift, move, lower, release,
  retract) and its time;
- trajectories as CSV, for robot programming and offline tools;
- an arm file (`schema/arm-v1.json`) to keep an arm's figures beside a scenario;
- task times for the robot pick cell (a workstation with `operator: "robot"`).

It runs in Node and in the browser, with no DOM and no three.js. It is not part
of `openflow3d.js` or any page bundle. The module is experimental (v1.x): it may
change in a minor release, with a CHANGELOG note.

## Quick start

```ts run
import { Simulation, Sink, Source, Workstation, vec3 } from 'openflow3d';
import { armPickTime, cycleTime, loadArm, taskTimes, timesAsDist, trajectoryCsv } from 'openflow3d/kinematics';

// An invented arm: every figure is an assumption (see "The example arm" below).
const arm = loadArm({
  arm: 1,
  name: 'Generic 6-axis arm (example)',
  geometry: { kind: 'spherical-wrist', a1: 0.15, a2: 0.1, b: 0, c1: 0.45, c2: 0.6, c3: 0.64, c4: 0.1 },
  joints: [
    { min: -170, max: 170, velocity: 150, acceleration: 500, jerk: 4000 },
    { min: -90, max: 135, velocity: 140, acceleration: 450, jerk: 3500 },
    { min: -110, max: 160, velocity: 160, acceleration: 550, jerk: 4500 },
    { min: -180, max: 180, velocity: 300, acceleration: 1200, jerk: 9000 },
    { min: -125, max: 125, velocity: 300, acceleration: 1200, jerk: 9000 },
    { min: -360, max: 360, velocity: 450, acceleration: 1800, jerk: 14000 },
  ],
  tool: { position: [0, 0, 0.12] },
  home: [0, 0, 90, 0, 90, 0],
});

// One unit picked at one point and placed at another (metres, in the arm's base frame, z up).
const pick: [number, number, number] = [0.75, -0.45, 0.05];
const place: [number, number, number] = [0.75, 0.45, 0.05];
const cycle = cycleTime(arm, { pick, place });
console.log(`cycle ${cycle.time.toFixed(2)} s:`, cycle.motion.phases.map((p) => `${p.name} ${p.duration.toFixed(2)}`).join(', '));

// The trajectory as CSV: time, joint angles, tool position and direction, phase.
const csv = trajectoryCsv(arm, cycle.motion);
console.log(csv.split('\n')[0]);

// The robot pick cell takes its time per unit from the arm: A totes sit at one point, B totes at another.
const sim = new Simulation({ seed: 1 });
const at: Record<string, [number, number, number]> = { A: pick, B: [0.45, -0.7, 0.05] };
const cell = new Workstation(sim, { id: 'cell', position: vec3(), operator: 'robot', pickTime: armPickTime(arm, { pick: (source) => at[source.data.sku as string]!, place }) });
cell.orderOutput = new Sink(sim, { id: 'orders-out' });
cell.sourceOutput = new Sink(sim, { id: 'totes-out' });
new Source(sim, { id: 'orders', output: cell.orderPort, interval: 1, limit: 50, make: () => ({ kind: 'order', data: { need: { A: 1, B: 1 } } }) });
new Source(sim, { id: 'totes', output: cell.sourcePort, interval: 1, make: (_s, i) => ({ kind: 'tote', data: { sku: i % 2 ? 'A' : 'B' } }) });
sim.run(600);
console.log(`${sim.metrics.count('cell.picks')} picks in 10 minutes, utilisation ${(cell.utilisation() * 100).toFixed(0)}%`);

// In scenario JSON, pickTime is a distribution: the times of the tasks, weighted by how often each comes up.
const pickTime = timesAsDist(taskTimes(arm, [{ pick, place }, { pick: at.B!, place }, { pick, place }]));
console.log('pickTime for the scenario:', JSON.stringify(pickTime));
```

## The arm

An arm has six joints, a geometry, joint limits, a tool and a home pose. In
code (`new KinematicArm({...})`) angles are radians and speeds rad/s; in the arm
file they are degrees and deg/s. Lengths are metres. The arm's base frame has
z up and the arm facing +x when joint 1 is at 0.

**Geometry.** Two kinds:

- `spherical-wrist`: the last three axes cross in one point, and the first
  three are an ortho-parallel chain, the layout of most six-axis industrial
  arms. Seven lengths, measured with every joint at 0, when the arm points
  straight up:

  | Length | What it is |
  |---|---|
  | `c1` | height of the shoulder axis (joint 2) above the base |
  | `a1` | forward offset of the shoulder from the joint-1 axis |
  | `b` | sideways offset of the arm from the joint-1 axis (usually 0) |
  | `c2` | upper arm, shoulder to elbow |
  | `c3` | forearm, elbow to the wrist centre |
  | `a2` | offset of the wrist centre across the forearm |
  | `c4` | wrist centre to the flange |

  `offsets` (six angles) moves each joint's 0 to where the arm's maker puts it.
  Inverse kinematics is closed-form and gives every solution.
- `dh`: six standard Denavit–Hartenberg links, each `Rz(θ + offset) · Tz(d) ·
  Tx(a) · Rx(alpha)`. Use it for an arm that is not a spherical wrist. Inverse
  kinematics is numerical (damped least squares).

**Joint limits.** Each joint has `min` and `max` angles, a top `velocity`, an
`acceleration` (also used to slow down) and, for S-curve moves, a `jerk`.

**Tool.** Where the tool point is in the flange frame, and which way it
points: its z axis is the direction it approaches a part. Default: the flange.

**Home.** The joint angles of the rest pose (`arm.home`). Default: all 0, or the
middle of a joint's range where 0 is outside it.

`arm.points(q)` gives points along the arm, base to tool, to draw it.

## Forward and inverse kinematics

- `arm.forward(q)`: the tool pose `{ position, rotation }` for joint angles `q`.
  `rotation` is a 3×3 matrix, row-major. `toolDown([x, y, z], yaw)` is the pose
  of a tool pointing straight down; `rotationFromRpy`, `rpyOf` and
  `quaternionOf` convert directions.
- `arm.solutions(pose, { near })`: every set of joint angles inside the limits
  that puts the tool at `pose`, nearest `near` first. For a spherical-wrist arm
  that is up to eight configurations (shoulder front or back, elbow up or
  down, wrist flipped or not), and more where a joint can turn a whole turn and
  stay inside its limits (joint 6 often can). For a `dh` arm it is the
  solutions found from `near` and from 24 fixed starting points, so it may miss
  some.
- `arm.inverse(pose, { near })`: the nearest solution. "Nearest" is the one the
  slowest joint reaches soonest at full speed, ties going to the smallest sum
  of squared joint changes. Pass the arm's current joint angles as `near`.

At a singularity some angles are free. With the wrist straight (joint 5 at 0)
only joint 4 + joint 6 is set: joint 4 stays where `near` has it. With the
wrist centre on the joint-1 axis, joint 1 stays where it is.

When no solution exists, `inverse` throws a `KinematicsError` whose `reason` says
why:

| `reason` | Meaning |
|---|---|
| `out-of-reach` | the pose is out of the arm's reach (the message says how) |
| `joint-limits` | the arm could reach the pose, but only with a joint outside its limits (the message names the joint) |
| `no-convergence` | a `dh` arm's numerical solver found no solution from any starting point |
| `path` | a straight-line move leaves the reach or passes too close to a singularity (the message says how far along) |
| `invalid` | a bad input: the message names the field |

## Moves and their times

**Joint moves.** `moveJoints(arm, from, to)` and `moveTo(arm, from, pose)` move
every joint at once, starting and stopping together. Each joint's shortest
move within its limits is worked out; the slowest joint sets the time, and the
others are stretched to the same time by lowering their top speed, so no joint
goes past its limits.

With a trapezoidal profile (the default) a joint moving a distance `d` with top
speed `v` and acceleration `a` takes

- `d / v + v / a` when it reaches full speed (`d ≥ v² / a`);
- `2 √(d / a)` for a short move that never reaches full speed.

`profile: "s-curve"` limits the jerk too (every joint needs a `jerk`): the
acceleration ramps up and down instead of jumping, and a move takes a little
longer. `Profile.make` and `Profile.minTime` give one axis's profile on its own.

**Straight-line moves.** `moveLinear(arm, from, pose, { speed, acceleration })`
moves the tool along a straight line while it turns evenly to the new
direction. The line is sampled every 5 mm (`step`) and every degree of turn,
with inverse kinematics at each sample, nearest the one before. The tool speed
follows a trapezoid (default 0.5 m/s, 2 m/s²); the time is then stretched until
every joint's speed and acceleration, measured between the samples, are within
its limits. A line that leaves the arm's reach, or passes so close to a
singularity that a joint would jump, throws with `reason: "path"`.

**Waits and joining.** `dwell(q, seconds, name)` holds still. `joinMotions([...])`
puts motions one after the other. `motionAt(motion, t)` gives the joint angles
at any time (straight between samples).

Every move returns a `Motion`: its `duration`, named `phases` (start and
duration), `samples` (time and joint angles, the first at 0 and the last at
`duration`) and the joint angles it `end`s at. The same inputs always give the
same motion.

## Pick and place

`pickAndPlace(arm, { from, pick, place })` is one cycle in eight phases:

1. `approach`: a joint move to `approach` metres (default 0.1) above the pick point;
2. `descend`: straight down to it;
3. `grip`: `gripTime` seconds (default 0.3);
4. `lift`: straight up;
5. `move`: a joint move to above the place point;
6. `lower`: straight down;
7. `release`: `releaseTime` seconds (default 0.2);
8. `retract`: straight up.

Pick and place points are a position (the tool pointing straight down) or a
full pose. The cycle's `duration` is the sum of its phases.

`cycleTime(arm, { pick, place })` is the time of a cycle that repeats: it starts
above the place point, where the cycle before left the arm, and ends there.

## The robot pick cell

A workstation with `operator: "robot"` takes its time per unit picked from
`pickTime`: a number or a function of the source and order loads in code, a
distribution in scenario JSON. The kinematics give either; the workstation and
the scenario format are unchanged, and a scenario without them runs exactly as
before.

- In code, `pickTime: armPickTime(arm, { pick, place })`. `pick` and `place` are
  points or poses, or functions of the source and order loads (where a SKU's
  tote sits, which order position). Each pair of points is worked out once.
- For scenario JSON, `taskTimes(arm, tasks)` gives each task's cycle time, and
  `timesAsDist(times)` turns them into `{ "choice": [[seconds, weight], ...] }`
  for `pickTime` (a plain number when they are all the same).

## Trajectories as CSV

`trajectoryCsv(arm, motion)` gives one row per sample:

```text
t_s,q1_deg,q2_deg,q3_deg,q4_deg,q5_deg,q6_deg,x_m,y_m,z_m,qw,qx,qy,qz,roll_deg,pitch_deg,yaw_deg,phase
```

Time in seconds; joint angles; the tool position in metres in the arm's base
frame; its direction as a unit quaternion and as roll, pitch and yaw about the
fixed X, Y and Z axes; and the phase. `{ angles: "rad" }` gives radians (the
columns are then `q1_rad` and so on); `digits` sets the decimal places (default 6).

## The arm file

An arm file is JSON, checked by `schema/arm-v1.json`. Angles are degrees.

```json
{
  "$schema": "../../schema/arm-v1.json",
  "arm": 1,
  "name": "Generic 6-axis arm (example)",
  "assumptions": "Every figure here is an assumption ...",
  "geometry": { "kind": "spherical-wrist", "a1": 0.15, "a2": 0.1, "b": 0, "c1": 0.45, "c2": 0.6, "c3": 0.64, "c4": 0.1 },
  "joints": [{ "min": -170, "max": 170, "velocity": 150, "acceleration": 500, "jerk": 4000 }, "... six in all"],
  "tool": { "position": [0, 0, 0.12], "rpy": [0, 0, 0] },
  "home": [0, 0, 90, 0, 90, 0]
}
```

- `loadArm(json)` builds the arm, or throws a `KinematicsError` listing every
  problem with its path (`joints[1].velocity: must be a number above 0`).
- `validateArmFile(json)` gives the same list without throwing.
- `armToFile(arm)` writes an arm back as a file.
- `armJsonSchema` is the schema as an object.

A `dh` geometry is `{ "kind": "dh", "links": [{ "a": 0.15, "alpha": -90, "d": 0.45 }, ...] }`.

### The example arm

[`examples/kinematics/generic-arm.json`](../examples/kinematics/generic-arm.json)
is an invented arm with about 1.4 m reach. It is not any real robot. **Every
figure in it is an assumption**: the lengths, joint limits, speeds,
accelerations, jerks, tool and home pose were chosen to be of a plausible size.
Replace them with your own arm's figures (from its data sheet) before relying
on a time it gives.

## Seeing it

`examples/browser/kinematics.html` (built by `npm run demo` into
`site/kinematics.html`) draws the example arm as simple links over a `FlowView`
between two conveyors, posed every frame from a pick-and-place cycle at the
view's time, with the phase times, the joint angles and a button to download
the trajectory CSV. The arm is added to `view.scene` and posed in a
`view.on('frame', ...)` listener; nothing in the renderer changes.

`openflow3d/kinematics/three` draws an arm the same way in your own page or
film: `armLinks(arm)` (a `KinematicArm`, or the arm file as `loadArm` reads it)
gives `ArmLinks`, a cylinder per link and a ball at each joint in one `Group`
(`object`), its frame the arm's base frame turned to three.js's y up.
`poseAt(motion, t)` poses it where the motion is at `t` seconds, and
`setJoints(q)` at given angles. A pose is a pure function of its input, so a
frame drawn alone matches the same frame of a film.

```ts run
import { moveJoints } from 'openflow3d/kinematics';
import { armLinks } from 'openflow3d/kinematics/three';

// `arm` is the arm made above with loadArm (an arm file works too: armLinks(file)).
const motion = moveJoints(arm, arm.rest, [0.6, -0.3, 0.4, 0.2, 0.5, -0.4]);
const drawn = armLinks(arm);  // add drawn.object to your scene, where the arm stands
drawn.poseAt(motion, 0.5);    // in a frame listener: drawn.poseAt(motion, view.time - start)
console.log(drawn.object.children.length > 0); // true
drawn.dispose();
```

It is in no page script.

## What it does not do

- No dynamics: payload, motor torque and gravity are not modelled. Joint speed
  and acceleration limits stand in for them, so give the limits that hold with
  your payload.
- No collision checks between the arm, the part and the cell.
- Straight-line moves check speed and acceleration between samples, not jerk.
- A `dh` arm's inverse kinematics is numerical: it may miss solutions, and a
  pose it cannot find is reported as not converged rather than out of reach.
- The pick cell's own picking rules (which source, which order) are the
  workstation's: the kinematics only give the time of each pick.
