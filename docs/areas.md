# Areas with live figures

`openflow3d/areas` draws areas on the plan (a packing zone, a dock, a cell, an
aisle block) and gives each one figures from any feed: OEE, scrap, yield,
first-time pass, counts, or anything else with a number. Each figure has
thresholds, so an area shows good, warning or bad at a glance, with how long
ago its last value came and a history. With tracks
([tracks.md](tracks.md)), it also says how long people and vehicles spent in
each area.

- **An areas file** ([`schema/areas-v1.json`](../schema/areas-v1.json)):
  polygons on the floor in metres, each with its figures, units, which way is
  better, and the `good` and `bad` thresholds.
- **Values from any feed:** a small JSON message
  ([`schema/area-figures-v1.json`](../schema/area-figures-v1.json)) checked like
  the other live feeds (format, per-source sequence, values older than the
  last dropped), or `set()` from a controller bridge or a simulation's
  counters.
- **Now and before:** per figure, its value, status, age and whether it is out
  of date; per area, its worst status; per figure, a history of the last
  values.
- **Time in areas:** tag-seconds and entries per area from a tracks recording,
  real or simulated.
- **Drawing** (`openflow3d/areas/three`): each area as a filled shape on the
  floor, coloured by status or any colour, with an outline; and a tool to draw
  new areas on the floor, with an editor (`AreasEditor`) that checks and undoes
  every change.
- **A panel** (`areaPanel`) of each area's figures with a small history chart.

The module is experimental (v1.x): it may change in a minor release, with a
CHANGELOG note. It is not part of `openflow3d.js` or any page bundle, and the
scenario format is unchanged.

## Areas and their figures

```ts run
import { LiveAreas, validateAreas, type AreasFile } from 'openflow3d/areas';

const areas: AreasFile = {
  areas: 1,
  list: [
    {
      id: 'packing',
      name: 'Packing',
      polygon: [[0, 0], [12, 0], [12, 8], [0, 8]],
      figures: {
        oee: { label: 'OEE', unit: '%', good: 85, bad: 65 },
        scrap: { label: 'Scrap', unit: '%', better: 'lower', good: 1, bad: 3, staleAfter: 600 },
      },
    },
    { id: 'dock', name: 'Dock', polygon: [[14, 0], [24, 0], [24, 8], [14, 8]], figures: { trucks: { label: 'Trucks waiting', better: 'lower', good: 1, bad: 4 } } },
  ],
};
console.log(validateAreas(areas)); // []

const live = new LiveAreas(areas);
live.apply({ areaFigures: 1, source: 'mes', seq: 1, values: [
  { area: 'packing', figure: 'oee', t: 0, value: 78 },
  { area: 'packing', figure: 'scrap', t: 0, value: 0.6 },
  { area: 'dock', figure: 'trucks', t: 0, value: 5 },
] });

console.log(live.figure('packing', 'oee', 120));
// { area: 'packing', figure: 'oee', label: 'OEE', unit: '%', value: 78, at: 0, age: 120, status: 'warning', stale: false }
console.log(live.areaStatus('packing'), live.areaStatus('dock')); // warning bad
```

With `better: 'higher'` (the default) a value at or above `good` is good, below
`bad` is bad, and in between is a warning; `better: 'lower'` turns that round.
With only `good`, falling short of it is a warning; with only `bad`, staying
clear of it is good. A figure with no value for `staleAfter` seconds (default
300) is out of date: `stale` is true and `areaStatus` leaves it out.

`live.history(area, figure)` gives the last values (500 by default; set
`history`), for a chart. `live.results`, `live.dropped` and `live.reasons`
count and explain what was refused, as for the other live feeds.

## Time in areas

```ts run
import { timeInAreas } from 'openflow3d/areas';
import type { TracksRecording } from 'openflow3d/tracks';

const zones: AreasFile = { areas: 1, list: [
  { id: 'aisles', polygon: [[0, -2], [10, -2], [10, 2], [0, 2]] },
  { id: 'desk', polygon: [[-2, -2], [1, -2], [1, 2], [-2, 2]] },
] };
// From the desk down an aisle in 10 s, 10 s picking, back in 10 s.
const walk: TracksRecording = { tracks: 1, points: { P1: [[0, -1, 0], [10, 9, 0], [20, 9, 0], [30, -1, 0]] } };

for (const a of timeInAreas(walk, zones, { step: 0.25 })) console.log(a.area, a.seconds.toFixed(1), a.entries);
// aisles 28.0 1
// desk 4.0 2
```

Each stretch between two positions is split into steps of at most `step`
seconds (default 1), and each step counts in every area its middle is in, so
overlapping areas each count it. Stretches longer than `gap` (default 10 s)
count as unseen. Filter by `tags`, `kind`, `team`, and a `from`–`to` window,
as for the other track analyses.

## Drawing

<!-- ts-prelude
import type { AreasFile, LiveAreas } from 'openflow3d/areas';
import type { FlowView } from 'openflow3d/three';
declare const areas: AreasFile; // as in the first example
declare const live: LiveAreas;
declare const view: FlowView;
declare function drawPreview(corners: readonly [number, number][]): void;
-->

```ts
import { AreasLayer } from 'openflow3d/areas/three';

const layer = new AreasLayer(areas);
view.scene.add(layer.group); // a FlowView or any three.js scene
live.onUpdate(() => {
  for (const a of areas.list) layer.setStatus(a.id, live.areaStatus(a.id));
});
```

The [floor demo](https://davidscotttufts.github.io/openflow3d/floor.html) shows this on an invented warehouse.

## Drawing and editing areas

```ts
import { AreasEditor } from 'openflow3d/areas';
import { AreasLayer, areaDrawTool } from 'openflow3d/areas/three';

const editor = new AreasEditor(areas); // or new AreasEditor() for an empty file
const stop = areaDrawTool(view.renderer.domElement, view.camera, editor, {
  snap: 0.5, // metres
  onDraft: (corners) => drawPreview(corners),
});
editor.onChange((file) => {
  // Redraw, save, or hand to LiveAreas.
  localStorage.setItem('areas', JSON.stringify(file));
});
```

`view.camera` is the camera at the moment of the call; pass `() => view.camera`
to follow a change of view (orbit to plan, say). A page whose clicks land on
something other than the canvas, such as a plan drawn over it, passes
`floorAt: (click) => ({ x, z })` (or `null`) and finds the floor points itself.

Click the corners on the floor, then double-click, press Enter or click the
first corner again to close the area; Backspace takes back the last corner and
Escape drops the draft. The editor checks every change against the file's rules
(at least three corners, no duplicate ids, thresholds the right way round) and
refuses what would break it. `moveCorner`, `insertCorner`, `removeCorner`,
`moveArea`, `updateArea` (name, colour, figures) and `removeArea` change an
area; `undo` and `redo` step through the last 200 changes.

Keys typed into a field elsewhere on the page are left alone. When the editor
refuses a finished draft (three corners in a line, say), the draft is kept and
`onError(error)` is called (by default the message goes to the console).
`LiveAreas.resetSource(source)` takes a feed's messages again after it restarts
its numbers.

## A panel of figures

```ts
import { areaPanel } from 'openflow3d/areas';

const stop = areaPanel(document.querySelector('#areas')!, live);
```

Each area gets a heading and a row per figure: its value and unit, its status
(or "Out of date"), a small chart of its history, and how long ago the last
value came. It updates as values arrive, from a message or `set()`. It is plain
HTML, so in React give it the element of a ref. `sparkline(points)` gives just
the chart, as SVG markup.

## Assistants: the `area_status` tool

The MCP server (`openflow3d-mcp`) has a `area_status` tool; see [AI assistants](ai.md)
for what it takes and gives. An in-page assistant can use the same definition
and answer: `AREA_STATUS_TOOL` and `areaStatusAnswer(args, { areas, messages })` from
`openflow3d/areas`.
