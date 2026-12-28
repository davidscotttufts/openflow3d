# Composing scenarios from fragments, and merging edits

`openflow3d/compose` (experimental) builds one scenario from pieces, and merges
two people's edits of one scenario.

- A **fragment** is a piece of a scenario (a pick cell, an infeed, a dispatch
  belt) with named **ports**: the track ends where loads come in and go out.
- A **site** places fragments, each under its own id prefix, at a position and
  turned about the floor's vertical axis, and joins their ports.
- `composeScenario` turns a site into one **ordinary scenario**. It validates
  and runs like one written by hand: the engine never sees the fragments.
- `mergeScenarios` merges two edits of one scenario by id and field by field,
  and lists every conflict with its path and both values.

The scenario format does not change. Sites and fragments are their own file
format, `compose: 1`, with the JSON Schema `schema/compose-v1.json`. It is
Node and browser code with no DOM, and is not in `openflow3d.js`.

## A fragment

A fragment has `compose: 1`, `kind: "fragment"`, scenario parts (`nodes`, and
if it needs them `demand`, `failures`, `kpis`, `equipment`, `liftGroups`) and `ports`. Its
coordinates are in its own frame: put its origin where it joins the rest, at
its in port for example.

```json
{
  "$schema": "../../schema/compose-v1.json",
  "compose": 1,
  "kind": "fragment",
  "name": "Pack cell",
  "ports": {
    "in": { "direction": "in", "track": "in-belt", "position": [0, 0.8, 0], "heading": 0 },
    "out": { "direction": "out", "track": "out-belt", "position": [7, 0.8, 2], "heading": 90 }
  },
  "nodes": [
    { "type": "track", "id": "in-belt", "path": { "start": [0, 0.8, 0], "segments": [{ "straight": 3 }] }, "speed": 1, "exits": ["pack"] },
    { "type": "station", "id": "pack", "position": [3.6, 0.8, 0], "processTime": { "uniform": [10, 14] }, "output": "out-belt" },
    { "type": "track", "id": "out-belt", "path": { "start": [4.2, 0.8, 0], "segments": [{ "straight": 0.8 }, { "arc": [2, 90] }] }, "speed": 1 }
  ],
  "kpis": [{ "name": "Pack busy", "utilisation": "pack" }]
}
```

A port is one end of a track:

| Field | Meaning |
|---|---|
| `direction` | `"in"`: loads enter at the start of `track`. `"out"`: loads leave at its end |
| `track` | The id of a track in the fragment. A track of a fragment it places is `"<instance>:<id>"` |
| `position`, `heading` | Optional. Where the track end is and which way loads travel there (degrees from +x toward +z). They are worked out from the track; if you give them, they are checked against it, so a port that drifts after an edit of the track is an error |

### A lift level as a port

Since 1.4 a port can also be one level's end of a `lift` in the fragment
(docs/equipment.md, "Vertical lift"), so a brick that is a lift can be joined
to tracks at any of its heights:

```json
{
  "compose": 1,
  "kind": "fragment",
  "nodes": [{ "type": "lift", "id": "vl", "position": [0, 0, 0], "levels": [{ "height": 0.8 }, { "height": 3.8 }, { "height": 6.8 }] }],
  "ports": {
    "in1": { "direction": "in", "track": "vl.L1.in" },
    "out3": { "direction": "out", "track": "vl.L3.out" }
  }
}
```

- `"<lift>.L<k>.in"` is an in port: joined from an out port, that track's exits
  get the node `"<instance>:<lift>.L<k>.in"`, where loads board at level k.
- `"<lift>.L<k>.out"` is an out port: joined to an in port, level k's `output`
  becomes that port's track (or another lift's level end). A level that already
  has an `output` can't be joined.
- Only heights are matched at a lift end: the track's end (or start) must be
  within `tolerance.gap` of the level's height. Where the track meets the mast on
  the floor, and its heading, are not checked. A `position` on such a port is
  checked for its height only.
- The direction must match the end (`ports.in1.direction: "vl.L1.in" is the
  lift's in end at L1; the port's direction must be "in"`), and the level must
  exist (`lift "vl" has levels L1 to L3, not L5`).
- A placed lift's level heights rise with the placement's `at` (they are world
  heights), and its `"<lift>.L<k>.in"` ends get the instance prefix like a
  workstation's ports.

A fragment names only its own nodes. It reaches the rest of the site only
through its ports, so a track exit or an output naming a node it doesn't have
is an error that names the fragment and the field.

There is one exception, for where a load is going rather than which track it
runs onto. In a destination (`load.dest`, also an entry of a `dest` list, and the stops
of a `load.route`), in an order release (`release.from`, `release.to` of `demand`) and among a
lift group's `members` (see "Lift groups in a fragment" below), an id that
starts with `/` names a node of the whole site by its composed id:

```json
{ "type": "source", "id": "arrivals", "output": "belt", "rate": 120, "load": { "dest": "/pack:bench" } }
```

- After the `/` comes the id as the composed scenario has it: the ids of the
  placed fragments joined by `:`, then the node's id (`/pack:bench`,
  `/cell:line:bench`, `/bench` for one of the site's own nodes). `/`, `//x`
  and `/a/b` are errors.
- It is not renamed when the fragment is placed, and the `/` is taken off in
  the scenario.
- Once the site is composed, each one is looked up. A node that is not there
  is an error with the fragment's own field:
  `fragments.infeed.nodes[0].load.dest: "/pack:bnch" names a node the composed site does not have (did you mean "/pack:bench"?)`.
- A load is sent to a node: to a lift, `"/cell:vl"`, never to one of its
  level ends (`"/cell:vl.L2.in"` is refused, naming the lift; the scenario's
  checks refuse a plain `"vl.L2.in"` as a destination too).
- `/id` is at most 512 characters after the `/`; a longer one is refused
  before anything else, and quoted only in part.
- It is read nowhere else. In an exit, an output, a chute, a crew, a failure,
  a KPI or an equipment record it is an error: tracks join only through
  ports.

A brick's `node` parameter
([library.md](library.md#naming-a-node-of-the-site)) is written this way.

### Lift groups in a fragment

A fragment can bring its own lift groups (`liftGroups`, as in a scenario:
docs/equipment.md, "Lifts that share traffic"), so a cell with two lifts
that share its traffic is one piece. Placed as `cell`, the group's `id` and its
members get the instance in front, as its routes and `dest` do:

```json
"liftGroups": [{ "id": "down", "members": ["lift-a.L2.in", "lift-b.L2.in"], "rule": "shortestQueue" }]
```

becomes `{ "id": "cell:down", "members": ["cell:lift-a.L2.in", "cell:lift-b.L2.in"], "rule": "shortestQueue" }`
in the composed scenario. A fragment placed twice has two groups, one for each
instance, so no member is in two groups.

- A member is one of the fragment's own in ends: a lift level's
  `"<lift>.L<k>.in"` or an aisle front lane's `"<aisle>.F<k>.in"`. A member it
  doesn't have is an error naming the fragment and the field.
- A member may also name an in end of the whole site as `/` and its composed id
  (`"/a:lift-a.L2.in"`), so a fragment can group lifts that other fragments
  bring. A composed id without the `/` is refused with the hint:
  `fragments.g.liftGroups[0].members[0]: unknown node "a:lift-a.L2.in" in fragment "g": a node of the whole site, by its composed id, is written with a "/" first (did you mean "/a:lift-a.L2.in"?)`.
- The group's counters follow it: a fragment KPI on `down.assigned` or
  `down.wait` reads `cell:down.assigned` and `cell:down.wait`. A KPI on one
  member's share is written with the member as the group names it:
  `down.assigned.lift-b.L2.in` reads `cell:down.assigned.cell:lift-b.L2.in`, and
  a member named site-wide keeps its `/` (`share.assigned./a:lift-b.L2.in` reads
  `g:share.assigned.a:lift-b.L2.in`).
- A site's own `liftGroups` name members by their composed ids
  (`"cell:lift-a.L2.in"`, or `"/cell:lift-a.L2.in"`).
- Group ids may not contain `:`. The composed groups are checked by the
  scenario validator, and a problem there names the group's fragment:
  `composed scenario: liftGroups[0].members: … (from fragments.cell.liftGroups[0])`.
- A site and fragments with no `liftGroups` compose exactly as before.

### An aisle's front lane as a port

Since 1.4 a port can also be one end of a storage aisle's front lane
(docs/equipment.md, "Front lanes at several heights"): `"<aisle>.F<k>.in"`
(an in or both lane; an in port) or `"<aisle>.F<k>.out"` (an out or both lane;
an out port, whose joined track becomes the lane's `output`). As at a lift end,
only heights are matched: the aisle's height plus the lane's.

## A site

```json
{
  "$schema": "../../schema/compose-v1.json",
  "compose": 1,
  "kind": "site",
  "name": "Packing line, composed",
  "seed": 7,
  "duration": 3600,
  "fragments": { "infeed": "infeed.json", "pack-cell": "pack-cell.json", "dispatch": "dispatch.json" },
  "use": [
    { "id": "in", "fragment": "infeed" },
    { "id": "cell", "fragment": "pack-cell", "at": [8, 0, 0] },
    { "id": "out", "fragment": "dispatch", "at": [15, 0, 2], "rotate": 90 }
  ],
  "connect": [
    { "from": "in.out", "to": "cell.in" },
    { "from": "cell.out", "to": "out.in" }
  ]
}
```

| Field | Meaning |
|---|---|
| `fragments` | The fragments the site and its fragments can place, by name: the fragment itself, or the name of its `.json` file (read beside the site file by the command line) |
| `use` | Fragments placed: `id` (the prefix of its ids; letters, digits, `_` and `-`), `fragment` (a name in `fragments`), `at` (where its origin goes, default `[0, 0, 0]`), `rotate` (degrees about the vertical axis through its origin, from +x toward +z like headings; default 0) |
| `connect` | Ports joined: `from` an out port, `to` an in port, each `"<instance>.<port>"` |
| `tolerance` | How far joined ports may be apart: `gap` in metres (default 0.01) and `angle` in degrees (default 1) |
| `name`, `description`, `seed`, `dt`, `duration`, `warmup`, `streams` | Copied to the scenario |
| `nodes`, `demand`, `failures`, `kpis`, `equipment`, `liftGroups` | The site's own, as in a scenario. They may name the composed ids, like `"cell:pack"` |

A fragment may place fragments too (`use` and `connect`), and forward one of
their ports as its own: `"track": "a:belt"`. Ids nest: `line:cell:pack`.

## What composing does

For each placed fragment, in `use` order:

1. **Ids** get the instance id and `:` in front: `pack` becomes `cell:pack`, also
   in inducts, pickups and drop-offs, in a workstation's ports
   (`cell:ws.source`) and in a lift's level ends (`cell:vl.L1.in`). Node ids may not contain `:` (nor `/`, which failure
   targets use), so a composed id can't clash with one written by hand.
2. **References** are rewritten: exits, outputs, chutes, crews, load
   destinations, order release lists, failure targets (`cell:aisle/lift/0`),
   KPI counters and utilisation (`cell:pack.processed`), equipment notes, and
   lift groups (their ids, members and counters: `cell:down`, `cell:lift-a.L2.in`).
   Run-wide counters such as `orders.completed` stay as they are. KPI names get
   the instance in front: `"cell: Pack busy"`. Demand ids get the prefix too.
3. **Geometry** is turned by `rotate` and then moved by `at`: positions, path
   starts and `to` points, crew homes and walk graphs, fleet waypoints, the
   `[dx, dz]` offsets of pickups, drop-offs and inducts, headings, yaws and
   pickup queue headings. Lengths, arcs and values in a node's own frame (a
   station's `operatorAt`, a dock's `unloadTo`) don't change. Coordinates are
   rounded to a nanometre, so `8 + 3.6` is written `11.6`. A quarter turn is
   exact.
4. **Joins**: each `connect` adds the in port's track to the exits of the out
   port's track (after any it has), once the out track's end and the in
   track's start are found to meet: within `tolerance.gap` metres and
   `tolerance.angle` degrees.

The scenario lists the site's own nodes first, then each placed fragment's
nodes in `use` order (a fragment's own nodes, then those it places). The
engine steps equipment in list order, so the same site always gives the same
scenario and, for the same seed, the same run. A site of fragments gives
exactly the same KPIs as the same plant written by hand in that order
(`test/compose.test.ts` checks this on the example).

Two things to know about turning a fragment by an angle that is not a multiple
of 90°: a crew's `route: "manhattan"` walks along x and z, so its walking
distances change; and a fleet pickup with no `queueHeading` gets one, so its
waiting loads queue along the turned direction (they are drawn turned along it).

The result is checked with the scenario validator. A problem there is reported
with the composed path and the fragment the node came from:
`composed scenario: nodes[3].processTime: is required (seconds per load) (from fragments.cell.nodes[1])`.

## Errors

`composeScenario` throws a `ComposeError` whose `issues` list every problem with
its path, for example:

| Problem | Message |
|---|---|
| Unknown fragment | `use[2].fragment: unknown fragment "dispach" (did you mean "dispatch"?); the site has "infeed", "pack-cell", "dispatch"` |
| Ports that don't meet | `connect[0]: port mismatch: "in.out" ends at [8, 0.8, 0] heading 0°, "cell.in" starts at [8.5, 0.8, 0] heading 0°: a gap of 0.5 m (tolerance 0.01 m)` |
| A port that isn't where its track ends | `fragments.belt.ports.out.position: port mismatch: the track ends at [2, 0.8, 0], 1 m from [3, 0.8, 0] (tolerance 0.01 m)` |
| Unknown port, wrong direction | `connect[0].from: "x" (fragment "belt") has no port "outt" (did you mean "out"?); its ports: in, out`; `"x.in" is an in port; "from" must be an out port` |
| Id collisions | `use[1].id: "x" is already the id of use[0]`; `fragments.belt.nodes[1].id: duplicate id "b"`; a `:` in a node id |
| Fragments in a loop | `fragments.b.use[0].fragment: fragments use each other in a loop: a → b → a` |
| Limits (`COMPOSE_LIMITS`) | nested more than 16 deep; more than 10,000 fragments placed in all; more than 100,000 nodes; more than 1,000 fragments in `fragments` |
| A fragment naming a node it doesn't have | `fragments.belt.nodes[0].exits[0]: unknown node "nowhere" in fragment "belt"; a fragment names only its own nodes, and reaches others through its ports` |
| A `/id` that names no node of the composed site | `fragments.infeed.nodes[0].load.dest: "/pack:bnch" names a node the composed site does not have (did you mean "/pack:bench"?)` |
| A `/id` where it is not read | `fragments.belt.nodes[0].exits[0]: "/pack:in" starts with "/", which names a node of the whole site: that is read only where a load is sent ("dest", "route"), orders are released ("release.from", "release.to") or lifts share traffic ("liftGroups" members). A fragment reaches other tracks through its ports` |

`validateComposeFile(file)` checks the shape of one site or fragment file on its
own, without composing.

## In code

```ts run
import { composeScenario, mergeScenarios, type FragmentSpec } from 'openflow3d/compose';
import { Simulation, buildScenario } from 'openflow3d';

// A belt 4 m long, with a port at each end.
const belt: FragmentSpec = {
  compose: 1,
  kind: 'fragment',
  ports: { in: { direction: 'in', track: 'b' }, out: { direction: 'out', track: 'b' } },
  nodes: [{ type: 'track', id: 'b', path: { start: [0, 0.8, 0], segments: [{ straight: 4 }] }, speed: 1 }],
};

// Three belts end to end, the third turned a quarter turn after a 90° bend.
const bend: FragmentSpec = {
  ...belt,
  nodes: [{ type: 'track', id: 'b', path: { start: [0, 0.8, 0], segments: [{ straight: 1 }, { arc: [1, 90] }] }, speed: 1 }],
};
const scenario = composeScenario({
  compose: 1,
  kind: 'site',
  seed: 3,
  fragments: { belt, bend },
  nodes: [
    { type: 'source', id: 'src', output: 'a:b', rate: 300 },
    { type: 'sink', id: 'end' },
  ],
  use: [
    { id: 'a', fragment: 'belt' },
    { id: 'c', fragment: 'bend', at: [4, 0, 0] },
    { id: 'd', fragment: 'belt', at: [6, 0, 1], rotate: 90 },
  ],
  connect: [
    { from: 'a.out', to: 'c.in' },
    { from: 'c.out', to: 'd.in' },
  ],
  kpis: [{ name: 'Out / h', rate: 'end.consumed' }],
});
// The last belt leads to the sink: a site's own nodes may name composed ids.
const last = scenario.nodes.find((n) => n.id === 'd:b');
if (last?.type === 'track') last.exits = ['end'];

const sim = new Simulation({ seed: scenario.seed });
const built = buildScenario(sim, scenario);
sim.run(1800);
console.log(scenario.nodes.map((n) => n.id).join(', ')); // src, end, a:b, c:b, d:b
console.log(built.kpis.map((k) => `${k.name}: ${k.value(sim)}`).join('; '));

// Two people edit the result: one speeds up the first belt, the other the last.
const ours = structuredClone(scenario);
const theirs = structuredClone(scenario);
(ours.nodes[2] as { speed: number }).speed = 1.5;
(theirs.nodes[4] as { speed: number }).speed = 0.8;
const merged = mergeScenarios(scenario, ours, theirs);
console.log(merged.clean, merged.conflicts.length); // true 0
```

## Merging two edits

`mergeScenarios(base, ours, theirs, { prefer? })` is a three-way merge of
scenario JSON: `ours` and `theirs` both started from `base`.

- Lists of items with ids (nodes, demand, and the inducts, pickups and drop-offs
  inside nodes) are matched by id, KPIs by name. Objects are merged key by key,
  so one person changing a track's `speed` and the other its `exits` merge
  cleanly. Other lists (points, path segments, exits, lanes) and plain values
  are taken whole.
- A change on one side only is taken. The same change on both sides is taken once.
- An id added on one side goes in after the item it follows there; ids added on
  both sides are both kept. A list reordered by one side keeps that order.
- **Conflicts** are never settled quietly. Each has a `path` (as
  `diffScenarios` writes it: `nodes[id=belt].speed`, `kpis[name=Out / h]`), a
  `kind` and the `base`, `ours` and `theirs` values:

| Kind | When |
|---|---|
| `both-changed` | Both changed a value, differently |
| `delete-edit` | One side removed what the other changed (a node, or a field) |
| `both-added` | Both added an item with the same id but different contents (or a key, differently) |
| `order` | Both reordered a list, differently |

Without `prefer`, a merge with conflicts has `merged: null`. With
`prefer: "ours"` or `"theirs"` it takes that side at each conflict and still
lists them, each with `resolved`. `issues` lists what the scenario validator
finds in the merged scenario: two clean edits can still make a broken one,
for example one side removing a node the other leads a track into.

## Command line and MCP

```sh
openflow3d compose examples/compose/site.json -o packing-line.json
openflow3d check packing-line.json
openflow3d merge base.json ours.json theirs.json -o merged.json            # exit 1 on conflicts, nothing written
openflow3d merge base.json ours.json theirs.json -o merged.json --prefer ours
```

`compose` reads the fragment files beside the site file and prints the scenario
without `-o`. `merge` lists each conflict on stderr; `--json` gives the whole
result. The MCP server has the tools `compose_scenario` (a site inline or by
path) and `merge_scenarios` ([AI assistants](ai.md)).

The example in `examples/compose/` is three fragment files (`infeed.json`,
`pack-cell.json`, `dispatch.json`) and `site.json`. Its figures (240 cartons an
hour, 10 to 14 s to pack one) are invented assumptions, not measurements.
