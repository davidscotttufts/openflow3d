# Believable motion in the 3D view

The simulation moves a load along a conveyor as a point: its heading is the
direction of the polyline piece under its centre, it is handed from one belt to
the next in one step, and it appears in a station's slot the moment the station
takes it. Drawn as it is simulated, a load snaps round a corner, jumps across
the gap at a transfer and pops into and out of a station.

`loadMotion` draws the same simulated motion more believably. It is off by
default, and it is visual only.

<!-- ts-prelude
import type { Timeline } from 'openflow3d';
import { FlowView, loadMotion, setMotion } from 'openflow3d/three';
declare const container: HTMLElement;
declare const source: Timeline;
-->

```ts
const view = new FlowView({ container, source, motion: loadMotion({ chordHeadings: true, easedJoins: true, stationEntry: true }) });
view.setMotion(loadMotion({ chordHeadings: true })); // change it at any time
view.setMotion(null); // back to drawing loads as simulated
setMotion(view, loadMotion({ easedJoins: true })); // the same as view.setMotion, as before
```

In React, `<OpenFlowView motion={motion}>` takes it as a prop and applies a
change to the live view without a rebuild; keep the `loadMotion(...)` in
`useMemo` (or outside the component) so it is not set again on every render.

## The view option

| `FlowView` | What it does |
|---|---|
| `motion` option | A `LoadMotion` (from `loadMotion`) or null. Default: none, loads drawn as simulated, exactly as before. A value that isn't a function or null throws. |
| `view.setMotion(motion)` | Changes it on a live view (null for none). A paused view is drawn again at once; a playing one from its next frame. |
| `setMotion(view, motion)` | The function from before the method; it calls `view.setMotion`. |

With a motion set, everything the view puts on a selected load keeps to the
drawn pose: the ride camera (so riding a load turns smoothly through a corner
instead of snapping round it), the orbit and plan camera that follows a
selected load, the selection ring and the label. With none, they keep to the
simulated pose, as before.

| Option | Default | What changes in the drawing |
|---|---|---|
| `chordHeadings` | false | On a conveyor a load is headed along the chord between its front and back (half its length either side of its centre), as a box resting on both would lie, so it turns smoothly through a corner instead of snapping at the corner point. Near a belt's end the front looks along the next belt when there is only one way on (else straight on), and just after a join the back looks along the belt it came from; a gap between the belts is closed over half a load length. Pitch follows the chord too, so a load tips over the top and foot of an incline. Positions are not changed. |
| `easedJoins` | false | Where one conveyor hands a load to the next (a merge, a transfer, the start of a belt), the drawn position and heading carry on from where the last belt left it and ease into the new belt's over its first `easeDistance` metres (or the gap between the belts, if longer). No jump at the handoff, even where the belts don't meet. |
| `stationEntry` | false | A load taken by a station eases from the end of its conveyor into its slot, over the time the conveyor takes to carry it `easeDistance` metres (or the distance to the slot, if longer). Leaving, it eases from the slot onto the outgoing conveyor over the conveyor's first `easeDistance` metres. |
| `easeDistance` | the load's length | Metres an ease takes: a number > 0. |

`loadMotion()` checks its options (an unknown key, a non-boolean switch or an
`easeDistance` that isn't a number > 0 throws). With every switch off it draws
exactly as without it. The view keeps it as `view.loads.motion` (a
`LoadLayer` built on its own takes the same field). `loadMotion` itself lives
beside `FlowView` rather than in it, so the pages `openflow3d build` makes,
which don't use it, don't carry it; the view only holds the function it is given.

## What changes, and what doesn't

- **Only the drawing.** `loadMotion` turns each load's simulated pose into the
  pose it is drawn at, in the load layer; the selection ring, the label and
  the camera that follows or rides with a load use the same drawn pose.
  Nothing is written back: load positions, timing, events, KPIs, counters and the run
  fingerprint are the same with it on or off (pinned by
  `test/motion-visual.test.ts`, and with a view riding a load by
  `test/motion-view-option.test.ts`).
- **The same frame for the same time.** Each drawn pose is a pure function of
  the simulation's state and time: the load's belt and distance along it, its
  history (to know which belt or station it came from and when it arrived),
  and the layout. Seeking to a time, replaying, or `renderAt(t)` for a video
  draws the same picture, and puts the ride camera, ring and label in the
  same place, every time.
- **Clearances are the simulation's.** A load drawn turning through a corner
  or easing across a join sweeps a slightly different area from the point
  the simulation moves. Where loads must not be drawn touching as they merge,
  give the merging track a `mergeClearance` ([equipment](equipment.md)).
- **What it needs.** The previous belt or station is read from the load's
  history. If `loadHistory` keeps so little that it is gone, a belt fed by one
  belt eases from that one and other joins are drawn as simulated. A load that
  leaves a station eases from the slot it stood in (the station remembers it,
  so a seek or replay draws the same).
  Loads on other equipment (shuttles, lifts, vehicles, sorters) are drawn as
  before.
- **Pages.** `loadMotion` is not in the pages `openflow3d build` makes, so
  their size is unchanged; a host that builds its own view (a studio, an app)
  imports it from `openflow3d/three`.
