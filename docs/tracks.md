# Tracks: what really happened on the floor

`openflow3d/tracks` reads where people and vehicles really went, from a
location system (UWB, RTLS, camera tracking, yard GPS), and turns it into the
same pictures and figures a simulation gives: paths walked and driven (a
spaghetti diagram), where tags spent their time, where they stood still, and how
far and how long they moved. A simulation's crews and fleets can be recorded in
the same format, so planned and real sit side by side.

- **Messages:** a small generic JSON message
  ([`schema/tag-positions-v1.json`](../schema/tag-positions-v1.json)), and
  Location objects from an omlox hub (the open location-hub standard), read
  over MQTT with `connectMqtt` or from any callback.
- **Checks on every message**, like the controller bridges: the format, a
  per-source sequence number (a repeated number is a duplicate, a lower one out
  of order), positions older than the tag's last (dropped and counted), and
  limits on tags per message and tags in all. Each refusal is counted, with a
  reason.
- **A tag map** ([`schema/tag-map-v1.json`](../schema/tag-map-v1.json)) says
  who or what each tag is on: kind (person, forklift, vehicle, robot, asset),
  name, colour, team and top speed.
- **Live cards:** per tag, where it is, how fast it moves, battery, when it was
  last heard from, and whether it is moving, still or stale.
- **Recordings** ([`schema/tracks-v1.json`](../schema/tracks-v1.json)): per
  tag, its positions in time order. Checked for **gaps** (no position for a
  while), **jumps** (faster than the tag can move) and **stale** tags (silent at
  the end).
- **Analyses**, pure functions with no page needed: paths, an occupancy or
  dwell grid over the floor, and distance, moving, still and unseen time per
  tag, for any window, tags, kind or team.
- **Tables:** `readTracksCsv` reads a location system's CSV export (time, tag,
  x, y and an optional z; commas, semicolons or tabs) into a recording, in
  metres, centimetres, millimetres or feet, moved to an origin and turned over
  if its y runs the other way, and counts the rows it left out. A date-time
  with no offset (no `Z` or `+02:00`) is read as UTC, so the same file gives
  the same times on any machine.
- **Planned against real:** `recordSimTracks` records a simulation's people and
  vehicles, `simPositions` says where each is now, and `compareMovement` sets
  the two side by side.
- **Drawing** (`openflow3d/tracks/three`): paths as lines, a grid as a
  coloured floor layer, and a marker per tag, in any three.js scene such as
  `FlowView`'s; replayed on the view's timeline or a player clock, with a
  trail and a camera that follows a tag.

The module is experimental (v1.x): it may change in a minor release, with a
CHANGELOG note. It is not part of `openflow3d.js` or any page bundle, and the
scenario format is unchanged.

## A recording and what it shows

```ts run
import { trackGrid, trackIssues, trackMovement, trackPaths, validateRecording, type TracksRecording } from 'openflow3d/tracks';

// One picker: walks 10 m along an aisle in 10 s, picks for 10 s, walks back in
// 5 s, is out of range for 20 s, then stands at the desk for 5 s.
const r: TracksRecording = {
  tracks: 1,
  tagMap: { tagMap: 1, tags: { P1: { kind: 'person', name: 'Picker 1', team: 'pickers' } } },
  points: { P1: [[0, 0, 0], [10, 10, 0], [20, 10, 0], [25, 0, 0], [45, 0, 0], [50, 0, 0]] },
};

console.log(validateRecording(r)); // []
console.log(trackMovement(r)[0]);
// { tag: 'P1', kind: 'person', team: 'pickers', metres: 20, moving: 15, still: 15, unseen: 20, movingShare: 0.5 }

// The path is two lines, split where the tag was unseen.
console.log(trackPaths(r)[0]?.lines.length); // 2

// Seconds per 5 m cell; dwell counts only time standing still.
console.log(trackGrid(r, { cell: 5, step: 0.5 }).seconds); // [12.5, 7.5, 10]
console.log(trackGrid(r, { cell: 5, step: 0.5, dwell: true }).seconds); // [5, 0, 10]

// The 20 s with no position is a gap (over the default 10 s).
console.log(trackIssues(r).map((i) => i.text)); // [ 'P1: no position for 20.0 s from 25.0 s' ]
```

Between two positions a tag is taken to move in a straight line, unless they
are further apart in time than `gap` (default 10 s): then it counts as unseen,
its path breaks, and no time or distance is counted for it. A tag below 0.2 m/s
(`STILL_SPEED`) counts as still.

A grid splits each stretch into steps of at most `step` seconds (default 1) and
counts each step in the cell its middle falls in. Smaller steps follow cell
edges more closely and cost more time. Give `bounds` to get the same grid for
two recordings.

## A table from a location system

```ts run
import { readTracksCsv } from 'openflow3d/tracks';

const csv = 'time;tag;x;y\n0;F1;0;0\n1;F1;1500;0\n2;F1;3000;0\n2;F1;;\n';
const { recording, rows, skipped, problems } = readTracksCsv(csv, { unit: 'mm', origin: [12, 4], mirror: true });
console.log(rows, skipped, problems); // 3 1 [ { line: 5, message: 'x, y or z is not a number' } ]
console.log(recording.points.F1); // [ [ 0, 12, 4 ], [ 1, 13.5, 4 ], [ 2, 15, 4 ] ]
```

The header names the columns in any order: time (`time`, `t` or `timestamp`;
seconds, or ISO 8601 date-times counted from the earliest row), tag (`tag`,
`id` or `name`), `x`, `y` across the floor and an optional `z` height. Each
tag's positions are put in time order. `origin` is where the table's (0, 0) is
in the plant, and `mirror` turns its y over (z = origin − y) for a system whose
y runs the other way.

## Live

```ts
import { connectMqtt } from 'openflow3d';
import { LiveTracks } from 'openflow3d/tracks';

const live = new LiveTracks({
  tagMap: { tagMap: 1, tags: { F1: { kind: 'forklift', name: 'Forklift 1' } } },
  staleAfter: 30, // seconds without a position before a tag is "stale"
  keep: 3600, // seconds of history kept per tag
});

live.onUpdate((moved) => {
  for (const card of live.cards()) console.log(card.tag, card.status, card.x.toFixed(1), card.z.toFixed(1), card.battery);
});

connectMqtt('wss://broker.example/mqtt', {
  topics: ['site/positions'],
  onMessage: (_topic, payload) => {
    const r = live.apply(payload); // connectMqtt has already parsed the JSON
    if (r.result !== 'applied') console.warn(r.result, r.reason);
  },
});

// Later: the last hour as a recording, for the analyses or to save.
const hour = live.recording({ name: 'Morning shift' });
```

`live.results` counts messages by what happened to them (applied, duplicate,
outOfOrder, invalid, tooMany), `live.late` counts dropped late positions, and
`live.reasons` keeps the last 20 refusals for a status line. A card's `jumps`
counts positions that came faster than the tag can move: a sign of a bad
anchor or a swapped tag.

A gateway that restarts numbers its messages from 0 again; `live.resetSource('uwb')`
forgets the last number from that source, so its next messages are taken.

### omlox Locations

Pass `omlox: { epoch }` (milliseconds since 1970 that is second 0 on your site
clock) and `LiveTracks` also reads omlox hub Location objects, one or a list:
`provider_id` is the tag, `position.coordinates` are metres in the hub's local
frame, and `timestamp_generated` is the time. omlox local coordinates have x
and y on the floor and z up, so y becomes the floor's z; pass `zFrom: '-y'` if
your hub's y axis runs the other way. Locations in another coordinate system
(`crs` other than `local`) are refused: set the hub to give local metres.

## Planned against real

```ts run
import { Simulation, buildScenario } from 'openflow3d';
import { compareMovement, recordSimTracks } from 'openflow3d/tracks';

const sim = new Simulation({ seed: 4 });
buildScenario(sim, {
  version: 1,
  duration: 600,
  nodes: [
    { type: 'source', id: 'in', output: 'belt', rate: 120 },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ to: [5, 0.8, 0] }] }, speed: 1, exits: ['st'] },
    { type: 'station', id: 'st', position: [5.6, 0.8, 0], processTime: 20, output: 'out', crew: 'crew' },
    { type: 'crew', id: 'crew', home: [10, 0, 5], size: 2, returnHome: true },
    { type: 'sink', id: 'out' },
  ],
});
const rec = recordSimTracks(sim, { every: 2 }); // before running: it only reads
sim.run(600);
const planned = rec.recording('Planned');

for (const m of trackMovement(planned)) console.log(m.tag, `${m.metres.toFixed(0)} m`, `${(m.movingShare * 100).toFixed(0)}% moving`);

// With a real recording of the same shift (from LiveTracks or a file), per kind:
// compareMovement(planned, real) → [{ group: 'person', planned: { tags, metresPerHour, movingShare }, real: { … } }]
console.log(compareMovement(planned, planned)[0]?.group); // person
```

`simPositions(sim)` gives where each person and vehicle is now, as
`{ tag, kind, team, x, z }` with the same tags, without recording anything: for
counting who is in an area during a run.

The recorder names people `<crew>/person/<n>` and vehicles
`<fleet>/vehicle/<n>`, and puts each in a team named after its crew or fleet,
so `compareMovement(planned, real, { by: 'team' })` compares them team by team
when the real tag map uses the same team names.

## Drawing

<!-- ts-prelude
import type { TracksRecording } from 'openflow3d/tracks';
import type { FlowView } from 'openflow3d/three';
declare const view: FlowView;
declare const recording: TracksRecording;
declare const t: number;
-->

```ts
import { FlowView } from 'openflow3d/three';
import { TracksLayer } from 'openflow3d/tracks/three';
import { positionsAt, trackGrid, trackPaths } from 'openflow3d/tracks';

const layer = new TracksLayer();
view.scene.add(layer.group);
layer.setPaths(trackPaths(recording, { kind: 'person' }), recording.tagMap);
layer.setGrid(trackGrid(recording, { cell: 1, dwell: true }));
layer.setMarkers(positionsAt(recording, t), recording.tagMap); // call again as t moves
```

Paths use each tag's colour from the tag map, or one of twelve colours by its
place among the tags: `layer.setTags(ids)` fixes that order (`attachTracks`
sets it from the recording), so a tag keeps its colour whichever tags are drawn. The grid goes from light to the full colour as time grows (on a square-root
scale, so short stays still show), and cells with no time are clear.

The [floor demo](https://davidscotttufts.github.io/openflow3d/floor.html) shows this on an invented warehouse.

## Replaying in a view

```ts
import { FlowView } from 'openflow3d/three';
import { TracksPlayer } from 'openflow3d/tracks';
import { TracksLayer, attachTracks } from 'openflow3d/tracks/three';

const layer = new TracksLayer();
view.scene.add(layer.group);

// Beside a simulation: the markers follow the view's own time.
const replay = attachTracks(view, layer, recording, { trail: 60, follow: 'F1' });
replay.follow(null); // stop following

// A recording on its own: a player is the clock.
const player = new TracksPlayer(recording);
attachTracks(view, layer, recording, { clock: player });
player.play(10); // ten times real time
player.seek(900);
```

Each frame, every tag's marker moves to where it was at that time (tags in a
gap, or before their first or after their last position, have none). `trail`
draws the last so many seconds of path behind each tag. Following keeps the
camera's distance and angle as it was when following began, moving with the
tag. `offset` shifts the view's time when the recording's clock started
elsewhere.

## The example

`examples/tracks/warehouse.ts` makes an invented 40 × 30 m warehouse: 8
pickers walking the aisles from a desk and 4 forklifts between the dock and the
racks, a position every 2 s for 30 minutes, with a little position noise. It is
computed from a seed, so it is the same everywhere. Nothing in it comes from a
real site.

## Assistants: the `tracks_summary` tool

The MCP server (`openflow3d-mcp`) has a `tracks_summary` tool; see [AI assistants](ai.md)
for what it takes and gives. An in-page assistant can use the same definition
and answer: `TRACKS_SUMMARY_TOOL` and `tracksSummaryAnswer(args, { recording, areas })` from
`openflow3d/tracks`.
