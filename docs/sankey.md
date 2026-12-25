# Where loads went: the Sankey diagram

A Sankey diagram shows where loads went: a box for each piece of equipment (or kind of equipment, or zone), as tall as the loads that came through it, and a band between two boxes as wide as the loads that moved from one to the other. Use it to see the main flows of a site at a glance, where loads split, and where they went round again.

Two functions in `openflow3d/data` make it, with no DOM: `flowSankey` gives the boxes and the links, and `sankeyLayout` says where to draw them. `<FlowSankey>` in `openflow3d/react` draws them.

## From a run or an event log

`flowSankey(input, options)` takes a run or an event log:

- a `Simulation` made with `recordHistory: true`;
- what `runScenario` returns (`{ sim, built }`), which also knows each node's type, for grouping by kind;
- an event log: `eventLog(sim)`, or `readEventLog(text)` of a CSV or OCEL 2.0 file from elsewhere (see [Live data and calibration](data.md)).

It follows each load's events in time. A move from one box to another is a link; events in the same box are not. A load is counted by the visit, so a tote that goes round twice counts twice where it went round.

```ts run
import { runScenario } from 'openflow3d';
import { flowSankey, sankeyLayout } from 'openflow3d/data';

// A source, a belt, a station and a sink: the smallest line there is.
const scenario = {
  version: 1,
  dt: 0.25,
  nodes: [
    { type: 'source', id: 'in', output: 'belt', interval: 20, load: { kind: 'tote' } },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 6 }] }, speed: 1, exits: ['pack'] },
    { type: 'station', id: 'pack', position: [7, 0.8, 0], processTime: 10, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
};
const run = runScenario(scenario, { seed: 1, duration: 600, recordHistory: true });

const flow = flowSankey(run);
console.log(flow.links.map((l) => `${l.source} → ${l.target}: ${l.value}`).join('\n'));
// in → belt: 31
// belt → pack: 30
// pack → out: 30
if (flow.links[0]!.value !== 31) throw new Error('expected 31 totes onto the belt');
for (const n of flow.nodes) if (n.in !== n.out + n.ended) throw new Error(`${n.id} does not add up`);
if (flow.left !== run.sim.loadsRemoved) throw new Error('what left is the throughput');

const layout = sankeyLayout(flow, { width: 600, height: 240 });
console.log(layout.columns, layout.nodes.map((n) => `${n.id} x ${n.x0} y ${n.y0}–${n.y1}`));
```

### What it gives

`flowSankey` returns plain data you can `JSON.stringify`:

- `nodes`: the boxes, in the order loads first reached them. Each has `in` (loads that came in: `arrived` from another box plus `started`, first seen here), `out` (moved on to another box), `ended` (last seen here) and `left` (of those, the ones that left the building here). For every box, `in` = `out` + `ended`.
- `links`: `{ source, target, value }`, largest first.
- `loads`: the loads counted. The `started` of all boxes add up to it, and so do the `ended`.
- `left`: the loads that left the building: the throughput. The `left` of all boxes add up to it. From a run this is every load the run removed (`sim.loadsRemoved`, when the window is the whole run), whichever equipment removed it.
- `from`, `to`: the first and last event counted.

### Options

| Option | Default | What it does |
|---|---|---|
| `groupBy` | `'node'` | `'node'`: a box per piece of equipment. `'kind'`: per kind of equipment (`station`, `track`, `sorter`…). `'zone'`: per zone. |
| `kinds` | from the scenario | `{ id: kind }`, for `groupBy: 'kind'`. With `{ sim, built }` the scenario's node types are used and these add to them. Places inside a node with ids of their own (a sorter's inducts, a fleet's pick-ups) are of their node's kind. An id not found is `"unknown"`. |
| `zones` | none | `{ zone: [equipment ids] }`, needed for `groupBy: 'zone'`. An id in no zone is in `"no zone"`; one in two zones is an error. |
| `loadKinds` | all | Only loads of these kinds, such as `['pallet']`. |
| `from`, `to` | the whole log | Only events in this window, in seconds (`to` not included). A load counts if it has an event in the window; it starts in the box it was first seen in there. |
| `threshold` | 0 | Boxes fewer than this many loads came into are put together into one box, `"other"` (its `members` lists them). Totals and conservation are kept. |
| `exits` | `consumed`, `shipped`, `palletized`, `emptied`, `staged` | For an event log only: the events after which a load has left the building. A run knows this itself. |

Grouping conveyor tracks by kind puts the belts before and after a sorter into one box, so most loads go round: the diagram is right, but zones usually say more.

<!-- ts-prelude
import type { Simulation } from 'openflow3d';
import { flowSankey } from 'openflow3d/data';
declare const run: { sim: Simulation }; // from runScenario(..., { recordHistory: true })
declare const zones: Record<string, string[]>;
-->

```ts
const byZone = flowSankey(run, {
  groupBy: 'zone',
  zones: { 'goods in': ['in-dock', 'depal', 'in-belt'], sorting: ['sorter', 'chute-1', 'chute-2'], 'goods out': ['pal-1', 'pal-2', 'out-1'] },
  loadKinds: ['case'],
  from: 3600,
  threshold: 20,
});
```

## The layout

`sankeyLayout(flow, options)` places the boxes and links, with no DOM, for your own drawing (SVG, canvas, a PDF):

- columns in the order loads flow; a box no load leaves goes in the last column;
- box heights by the loads through them, on one scale for all columns, so the fullest column fills the height;
- links as cubic curves (`path`, SVG path data) drawn with a stroke `width` wide, stacked at each box in the order of the box at the other end;
- `iterations` rounds of moving boxes toward the boxes they trade with, which makes fewer links cross (`crossings` counts the pairs of links between the same two columns that still cross). Boxes in a column never overlap.
- Moves back to an earlier column (a loop, such as totes going back to storage) are marked `back` and drawn below the boxes; `height` then includes the room they take.

| Option | Default | What it does |
|---|---|---|
| `width` | 600 | Width in pixels. |
| `height` | 320 | Height of the boxes in pixels. |
| `nodeWidth` | 14 | Width of a box. |
| `nodePadding` | 12 | Space between boxes in a column. |
| `iterations` | 8 | Rounds of moving boxes; 0 keeps them in order. |

Both functions are pure: the same input always gives the same output.

## The chart

`<FlowSankey>` in `openflow3d/react` (React 18 and 19) draws what `flowSankey` gives, as plain SVG:

```tsx
import { flowSankey } from 'openflow3d/data';
import { FlowSankey } from 'openflow3d/react';

<FlowSankey flow={flowSankey(run, { groupBy: 'zone', zones })} width={900} height={360} theme="dark" />;
```

- Hovering a box shows its loads in, on, ended and left; hovering a band shows its loads and its share of what left the box it comes from.
- With focus, up and down move between boxes in a column, left and right between columns, and Enter reads the box and where its loads went (in a live region). `onSelect` hears the box or band chosen.
- A table of the boxes and a table of the links are always there for screen readers; the Table button shows them instead of the diagram.
- `theme="dark"` or light; box colours can be set with `--of3d-sankey-0` … `--of3d-sankey-6`, and the rest with the kit's CSS variables (see [React](react.md)). `names` gives box names other than the ids.
- All text can be translated with `strings` (`defaultFlowSankeyStrings` is the English).

`examples/browser/sankey.html` (`npm run demo` builds it as `sankey.html`) shows one hour of the example distribution centre, by equipment, kind or zone, for one kind of load, from a later minute, and with small flows put together. The site and its figures are invented.
