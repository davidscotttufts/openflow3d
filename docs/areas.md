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
  floor, coloured by status or any colour, with an outline.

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

```ts
import { AreasLayer } from 'openflow3d/areas/three';

const layer = new AreasLayer(areas);
view.scene.add(layer.group); // a FlowView or any three.js scene
live.onUpdate(() => {
  for (const a of areas.list) layer.setStatus(a.id, live.areaStatus(a.id));
});
```

Still to come: drawing areas in the layout editor, and a panel with each
area's figures and a history chart.
