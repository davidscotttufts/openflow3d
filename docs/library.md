# Bricks and libraries

A **brick** is a ready-made part: a straight conveyor, a curve, a merge, a
workstation. It has parameters (a length, a speed), ports where it joins other
bricks, and the names of the 3D models it is drawn with. A **library** is a
list of bricks. A **placement solver** works out where a brick goes so that
one of its ports meets a port of a brick already there, and what to add to the
site to join them.

It is in `openflow3d/library`. It is experimental: it may change in a minor
release. It has no DOM and no three.js, runs in Node and in the browser, and
is in no page script.

It is built on [`openflow3d/compose`](compose.md). A brick holds a compose
fragment. Placing bricks edits a compose site. `composeScenario` turns the
site into one ordinary scenario, which validates and runs like one written by
hand. The scenario format does not change, and the engine never sees a brick.

No code of a brick ever runs. A brick is data: parameter values are put into
the fragment by name, and the only arithmetic is a small expression read by
the library's own parser, never `eval`.

## A brick

This is the straight conveyor of the example library
([`examples/library/bricks/straight.json`](../examples/library/bricks/straight.json)),
a little shortened:

```json
{
  "$schema": "../../../schema/library-v1.json",
  "id": "straight",
  "version": "1.0.0",
  "title": "Straight conveyor",
  "category": "conveyor",
  "tags": ["conveyor", "straight"],
  "keywords": ["belt", "roller"],
  "params": {
    "type": "object",
    "properties": {
      "length": { "type": "number", "title": "Length (m)", "default": 4, "minimum": 0.5, "maximum": 30 },
      "speed": { "type": "number", "title": "Speed (m/s)", "default": 1, "minimum": 0.1, "maximum": 3 }
    }
  },
  "fragment": {
    "compose": 1,
    "kind": "fragment",
    "nodes": [
      { "type": "track", "id": "belt", "path": { "start": [0, 0.8, 0], "segments": [{ "straight": 4 }] }, "speed": 1 }
    ]
  },
  "bind": [
    { "pointer": "/fragment/nodes/0/path/segments/0/straight", "param": "length" },
    { "pointer": "/fragment/nodes/0/speed", "param": "speed" },
    { "pointer": "/ports/1/position/0", "param": "length" }
  ],
  "ports": [
    { "id": "in", "kind": "flow-in", "key": "belt-600", "position": [0, 0.8, 0], "heading": 0,
      "tolerance": { "distance": 0.01, "angle": 1 }, "track": "belt" },
    { "id": "out", "kind": "flow-out", "key": "belt-600", "position": [4, 0.8, 0], "heading": 0,
      "tolerance": { "distance": 0.01, "angle": 1 }, "track": "belt" }
  ],
  "models": [{ "url": "https://example.com/library/models/straight.glb", "node": "belt" }],
  "thumbnail": { "path": "thumbnails/straight.png" }
}
```

| Field | What it is |
|---|---|
| `id` | The brick's name: lower-case letters, digits and `-`. Needed. |
| `version` | `MAJOR.MINOR.PATCH`, with an optional `-suffix`. Needed. A library may hold several versions of one brick. |
| `title` | A short name to show. Needed. |
| `description`, `category`, `tags`, `keywords` | For a catalogue: what it is, where it is filed, and words a search also matches. |
| `fragment` | The compose fragment, before the parameters are put in. Needed. |
| `params` | The parameters, as a JSON Schema. Needed (`{ "type": "object", "properties": {} }` for none). |
| `bind` | Values put into the fragment and the ports by JSON pointer. |
| `ports` | Where the brick joins others. Needed (`[]` for none). |
| `models` | The 3D models it is drawn with, by reference. Needed (`[]` for none). |
| `thumbnail` | A picture for a catalogue, by reference. |
| `signature` | Only a label, set by `openLibraryBundle`: the field by itself proves nothing. See [signed bundles](#private-libraries-and-signed-bundles). |

The schema is [`schema/library-v1.json`](../schema/library-v1.json). It covers
a library file and a brick file. An unknown field is an error.

The fragment is an ordinary compose fragment in its own frame, with one rule
more: it places no fragments of its own (`use` and `connect` are refused). Put
the brick's origin where it joins the rest, at its in port for example.

## Parameters

`params` is a JSON Schema of an object, in a small subset:

| In `params` | Meaning |
|---|---|
| `type` | `"object"`. |
| `properties` | The parameters by name. A name is letters, digits and `_`, starting with a letter or `_`. |
| `required` | The parameters a value must be given for. |
| `additionalProperties` | May be written, and only as `false`. A value for a parameter the brick does not have is always an error. |

| In a parameter | Meaning |
|---|---|
| `type` | `"number"`, `"integer"`, `"boolean"`, `"string"` or `"node"`. A `node` is the id of a node of the site: see [Naming a node of the site](#naming-a-node-of-the-site). |
| `title`, `description` | For the input a host draws. |
| `default` | The value when none is given. A parameter without one must be in `required`, or be `optional`. |
| `optional` | `true`: the parameter may be left out, and what it would fill is then left out of the brick: see [Leaving a field out](#leaving-a-field-out). It has no default and is not in `required`. |
| `minimum`, `maximum` | The range of a number or an integer, both ends included. |
| `enum` | The values a number, an integer or a text may take. |
| `maxLength` | The longest a text may be: 1000 characters at most, which is also the default. |

Nothing else of JSON Schema is read. Another keyword (`oneOf`, `pattern`,
`multipleOf`) is an error, so a brick never means more than this library
checks.

## Putting the values in

There are two ways, and a brick may use both.

**`${name}` inside a text.** Every text in the fragment may hold `${name}`,
which is replaced by that parameter's value: `"mergePolicy": "${policy}"`,
`"load": { "kind": "${kind}" }`. The text stays a text. Write `$${` for a
plain `${`. A `${` that names no parameter, or has no `}` after a name, is an
error. A value is put in as it is: a `${…}` inside a value is not filled in
again.

**`bind`, for whole values.** Each entry puts one value where a JSON pointer
([RFC 6901](https://www.rfc-editor.org/rfc/rfc6901)) says. This is how a
number gets into the fragment: the track's length above.

| In a `bind` entry | Meaning |
|---|---|
| `pointer` | Where the value goes, from the brick's root: under `/fragment` (anything but its `compose` and `kind`) or a port's `position` or `heading` (`/ports/1/position/0`, `/ports/1/heading`). With `node` or `port`, from that node or port instead: `/speed`, `/position/0`. |
| `node` | Optional. The id of a node of the fragment that the pointer starts at. |
| `port` | Optional. The id of a port of the brick that the pointer starts at. |
| `param` | The parameter whose value goes there. Give this or `expr`. |
| `expr` | Arithmetic over number parameters whose result goes there. Give this or `param`. |

The pointer must lead to a value that is already there, a number, a text or
true or false. So the brick as written is a whole example of itself with its
defaults, and a pointer with a typo is an error rather than a new field. Two
entries may not lead to the same value.

An expression has numbers, parameter names, `+ - * / ^`, brackets, and the
functions `min`, `max`, `abs`, `sqrt`, `floor` and `ceil`: `"length + 0.6"`,
`"-radius"`, `"max(length, 2) / 2"`. There are no comparisons, no `if`, and no
other functions. It is read by the same parser as the
[system-dynamics](system-dynamics.md) models, and is never run as code. Its
result must be a finite number with the values given: `length / n` with `n`
at 0 is an error.

### By id rather than by index

`/fragment/nodes/3/speed` breaks when a node is added above the fourth. An
entry can name its node or port by id, and the pointer then starts inside it:

```json
"bind": [
  { "node": "belt", "pointer": "/path/segments/0/straight", "param": "length" },
  { "node": "belt", "pointer": "/speed", "param": "speed" },
  { "port": "out", "pointer": "/position/0", "param": "length" }
]
```

These are the straight's three entries again, and they keep working wherever
`belt` and `out` stand in their lists. Pointers by index work as before, and
a brick may mix the two.

A pointer that starts with `/fragment` (with `node`) or `/ports` (with
`port`) is still read as the whole pointer. It must then lead into the node
or port with that id. If the id and the index disagree, that is an error
which names both: `leads into nodes[0], "arrivals", but "node" says "belt",
which is nodes[1]`. An id the fragment does not have, or has twice, is an
error too, and so is an entry with both `node` and `port`.

### Leaving a field out

A parameter with `"optional": true` may be given no value. Then everything
that needs its value is left out of the instantiated brick:

- the field a `bind` entry would fill with it, or with an expression that
  uses it;
- a field whose text holds its `${name}`;
- when either of those is an entry of a list, that entry, and the entries
  after it move up.

```json
"params": { "type": "object", "properties": { "gap": { "type": "number", "optional": true, "minimum": 0, "maximum": 1 } } },
"fragment": { "compose": 1, "kind": "fragment", "nodes": [{ "type": "track", "id": "lane", "spacing": 0.05, "path": { "segments": [{ "straight": 4 }] } }] },
"bind": [{ "node": "lane", "pointer": "/spacing", "param": "gap" }]
```

With `gap` at 0.2 the lane has `"spacing": 0.2`. With no `gap` it has no
`spacing` at all, and the engine's own default applies. The brick as written
still holds a value there (0.05): it says where the field is, and is never
used.

An optional parameter has no default (it would then never be left out) and is
not in `required`. `values` of the result lists only the parameters that have
a value. A port's position and heading cannot depend on an optional
parameter: a port is always somewhere. What is left must still be a sound
fragment: `validateBrick` fills the brick in with every optional parameter
left out and runs the scenario's checks over the result.

## Instantiating a brick

`instantiateBrick(brick, values)` puts the values in and gives a plain compose
fragment, with the ports in numbers.

```ts run
import { instantiateBrick, validateBrick, LibraryError, type Brick } from 'openflow3d/library';

const tolerance = { distance: 0.01, angle: 1 };
const straight: Brick = {
  id: 'straight',
  version: '1.0.0',
  title: 'Straight conveyor',
  params: {
    type: 'object',
    properties: {
      length: { type: 'number', title: 'Length (m)', default: 4, minimum: 0.5, maximum: 30 },
      speed: { type: 'number', title: 'Speed (m/s)', default: 1, minimum: 0.1, maximum: 3 },
    },
  },
  fragment: {
    compose: 1,
    kind: 'fragment',
    nodes: [{ type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 4 }] }, speed: 1 }],
  },
  bind: [
    { pointer: '/fragment/nodes/0/path/segments/0/straight', param: 'length' },
    { pointer: '/fragment/nodes/0/speed', param: 'speed' },
    { pointer: '/ports/1/position/0', param: 'length' },
  ],
  ports: [
    { id: 'in', kind: 'flow-in', key: 'belt-600', position: [0, 0.8, 0], heading: 0, tolerance, track: 'belt' },
    { id: 'out', kind: 'flow-out', key: 'belt-600', position: [4, 0.8, 0], heading: 0, tolerance, track: 'belt' },
  ],
  models: [],
};

console.log(validateBrick(straight)); // []

const six = instantiateBrick(straight, { length: 6 });
console.log(six.values); // { length: 6, speed: 1 }
console.log(six.ports[1]!.position); // [ 6, 0.8, 0 ]
console.log(six.fragmentName); // straight-1-0-0-…: the same for the same brick, version and values

try {
  instantiateBrick(straight, { lenght: 6, speed: 9 });
} catch (e) {
  if (e instanceof LibraryError) console.log(e.issues.map((i) => `${i.path}: ${i.message}`));
  // values.lenght: unknown parameter (did you mean "length"?). The brick has: length, speed
  // values.speed: must be at most 3, got 9
}
```

It is deterministic: the same brick and values give the same result every
time, down to the fragment's name, and the brick itself is never changed.

`instantiateBrick` throws a `LibraryError` whose `issues` list every problem
with its path:

| Problem | Path |
|---|---|
| A value for a parameter the brick does not have | `values.lenght` |
| A required parameter with no value | `values.count` |
| A value of the wrong type, out of range, not in the `enum`, too long, or not finite | `values.length` |
| An expression that gives no finite number with these values | `bind[2].expr` |
| A port that is not at its track's end with these values | `ports[1].position` |
| Something the scenario's own checks refuse in the filled-in nodes | `fragment` |

The last one comes from composing the fragment alone, which runs the scenario
validator over its nodes. So a brick that instantiates also composes. The
one exception is a brick with a value for a `node` parameter: the node it
names is in the site, not in the brick, so that check waits until the site is
composed ([Naming a node of the site](#naming-a-node-of-the-site)).

## Ports

| In a port | Meaning |
|---|---|
| `id` | The port's name in the brick: letters, digits, `_` and `-`. |
| `kind` | `"flow-in"`, `"flow-out"`, `"mount"` or `"signal"`. |
| `key` | What fits what, like `"belt-600"`. You choose the keys of your library. |
| `position` | Where the port is, `[x, y, z]` in metres in the brick's own frame, y up. `y` is the height above the brick's own ground, the plane y = 0 of its frame: see [Heights](#heights). |
| `heading` | Degrees from +x toward +z, as everywhere in a scenario. For a flow port, the direction of travel. For a mount or signal port, pointing out of the brick. |
| `tolerance` | `{ distance, angle }`, in metres and degrees: how far the port may be from its track's end, and from a port it meets. |
| `track` or `port` | A flow port only: what it stands for in the fragment. `track` is a track of the fragment: its start for a flow-in port, its end for a flow-out port. `port` is a port of the fragment's own `ports`. Give one of the two. |
| `title` | A short name to show. |

Two ports are **compatible** when their keys are the same and their kinds
pair up:

| Kind | Pairs with | When placed |
|---|---|---|
| `flow-out` | `flow-in` | The two are at one point, heading the same way. Loads run from the out port's track onto the in port's track. |
| `mount` | `mount` | The two are at one point, with opposed headings: each points out of its own brick, so the bricks stand face to face. Nothing is joined in the simulation. |
| `signal` | `signal` | Nothing moves and nothing is joined. They are listed for the host to wire as it sees fit. |

A port's position and heading may depend on the parameters: the straight's
out port moves with `length` through its third `bind` entry.

Since 1.4 `track` can also be one level's end of a lift in the fragment
(`"vl.L1.in"`, `"vl.L3.out"`) or one end of an aisle's front lane
(`"store.F2.in"`), as in a fragment's own ports
([compose.md](compose.md#a-lift-level-as-a-port)). Only the port's height is
checked there, against the level or lane; the rest of its position and its
heading are yours to choose, and they are where a neighbour snaps to.

A flow port is checked against the real end of its track every time the brick
is instantiated. If the two differ by more than the port's tolerance, that is
an error which says by how much. A port that forgets to follow its parameter
is caught the first time a value is not the default. In the result, a flow
port holds its track's own end, so placing by it is exact.

## The placement solver

The solver is pure functions. It keeps no site, and changes none of its
arguments.

| Function | What it gives |
|---|---|
| `compatiblePorts(a, b)` | Every pair of ports of two bricks that fit. |
| `portsFit(p, q)` | Whether two ports fit. |
| `place(a, portA, b, portB, options?)` | Where brick `b` goes so its port meets a port of the placed brick `a`, and the edits of the site. With `options.meeting`, every other pair of ports that then meets is joined too. |
| `placeAt(b, transform)` | A brick placed on its own, joined to nothing: the first brick of a site. |
| `nearestSnap(placed, candidate, placement, maxDistance)` | The nearest place a dragged brick would click into. |
| `meetingPorts(placed, candidate)` | The ports of a placed brick that already meet another's, within tolerance. |
| `joinPorts(a, portA, b, portB)` | The `connect` entries that join two ports. |
| `applyPlacement(site, placement)` | A new site with the placement added. |
| `removeInstance(site, instance)` | A new site without a placed brick. |
| `placedBricks(site, bricks)` | The bricks placed in a site, with where they are and the ports already joined. |
| `nodeRefIssues(site, bricks)` | Every node a placed brick names through a `node` parameter that the site does not have. |
| `composeBricks(site, bricks)` | The scenario of the site, after that check. |

`place` returns `{ transform, edits }`. The transform is `{ at, rotate }`: where
the brick's origin goes, and a turn about the vertical axis in degrees, as a
compose site has them. The edits are the fragment for the site's `fragments`,
the entry for its `use`, and the entries for its `connect`.

```ts run
import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
// instantiateBrick is imported in the first example: on its own, this one needs it too.
import { applyPlacement, findBrick, loadLibrary, nearestSnap, place, placeAt, type PlacedBrick } from 'openflow3d/library';
import { composeScenario, type SiteSpec } from 'openflow3d/compose';
import { Simulation, buildScenario, validateScenario } from 'openflow3d';

// The module opens no file: you give it the function that does. A link inside
// the folder can lead out of it, so check where the file really is.
function folderReader(folder: string) {
  return async (path: string) => {
    const root = await realpath(folder);
    const file = await realpath(join(root, path));
    const inside = relative(root, file);
    if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) throw new Error('is a link out of the folder');
    return readFile(file, 'utf8');
  };
}
const library = await loadLibrary('library.json', folderReader('examples/library'));
console.log(library.bricks.map((b) => b.id));
// [ 'straight', 'curve-left', 'curve-right', 'merge', 'divert', 'work-spur', 'source', 'sink', 'platform' ]

const brick = (id: string, values?: Record<string, number | string>) => instantiateBrick(findBrick(library, id)!, values);

// The first brick goes where you put it.
let site: SiteSpec = { compose: 1, kind: 'site', name: 'A snapped line', seed: 7, duration: 1800 };
const infeed = { instance: 'infeed', brick: brick('source', { rate: 300 }) };
const first = placeAt(infeed, { at: [0, 0, 0], rotate: 0 });
site = applyPlacement(site, first);
const placed: PlacedBrick[] = [{ ...infeed, ...first.transform }];

// Each next brick clicks onto the out port of the one before.
for (const [instance, id, values] of [
  ['belt', 'straight', { length: 6 }],
  ['bend', 'curve-right', { radius: 1.5 }],
  ['join', 'merge', undefined],
  ['end', 'sink', undefined],
] as const) {
  const next = { instance, brick: brick(id, values) };
  const placement = place(placed[placed.length - 1]!, 'out', next, 'in');
  site = applyPlacement(site, placement);
  placed.push({ ...next, ...placement.transform });
}
console.log(site.use!.map((u) => [u.id, u.at, u.rotate]));
// [ 'infeed', [0, 0, 0], 0 ], [ 'belt', [1, 0, 0], 0 ], [ 'bend', [7, 0, 0], 0 ],
// [ 'join', [8.5, 0, 1.5], 90 ], [ 'end', [8.5, 0, 4.5], 90 ]

// A second infeed, dragged roughly near the merge's side port: it snaps on.
const side = { instance: 'side', brick: brick('source', { rate: 120, kind: 'carton' }) };
const snap = nearestSnap(placed, side.brick, { at: [10.6, 0, 3.2], rotate: 170 }, 1)!;
console.log(snap.a.instance, snap.portA, snap.portB, snap.transform); // join side out { at: [ 11, 0, 3 ], rotate: 180 }
site = applyPlacement(site, place(snap.a, snap.portA, side, snap.portB));

// The site is an ordinary compose site, and composes into an ordinary scenario.
const scenario = composeScenario(site);
console.log(validateScenario(scenario)); // []
const sim = new Simulation({ seed: scenario.seed });
const built = buildScenario(sim, scenario);
sim.run(1800);
console.log(built.kpis.map((k) => [k.name, k.value(sim)])); // [ [ 'end: Out / h', … ] ]
```

### Snapping while dragging

`nearestSnap` is what a click-into-place editor calls on every pointer move.
You give it the placed bricks, the dragged brick, roughly where the pointer
has it, and how far a port reaches. It gives back the closest pair of ports
that fit, the distance between them, and where the dragged brick goes so they
meet, or `null` when nothing is in reach.

- Signal ports are left out, and so are the ports a placed brick lists in
  `taken`. `placedBricks(site, bricks)` fills `taken` from the site's
  `connect`.
- `options.maxAngle` leaves out a snap that would turn the brick further than
  that many degrees from where it is held.
- Of two pairs equally near, the first in the order of the list wins, so the
  answer depends on nothing else.
- It remembers where each placed brick's ports are, by the `PlacedBrick`
  object. Treat a `PlacedBrick` as fixed, and make a new object to move one.
  Apart from that it allocates only its result. A test runs it against 600
  placed bricks and compares every answer with a search of every pair.

### More than one pair of ports

Two bricks can meet at several ports at once: two stations with two lines
each, two storage aisles face to face. And a brick can land on two others (a
straight dropped into a gap). `place` joins only the pair it was given unless
you ask for more:

<!-- ts-prelude
import { place, placedBricks, type BrickInstance, type InstantiatedBrick, type PlacedBrick } from 'openflow3d/library';
import type { SiteSpec } from 'openflow3d/compose';
declare const a: PlacedBrick;
declare const b: BrickInstance;
declare const site: SiteSpec;
declare const bricks: InstantiatedBrick[];
-->

```ts
const one = place(a, 'left-out', b, 'left-in'); // one connect entry
const both = place(a, 'left-out', b, 'left-in', { meeting: true }); // a's other ports too
const all = place(a, 'left-out', b, 'left-in', { meeting: placedBricks(site, bricks) }); // every placed brick's
console.log(both.joined); // [ { a: 'a', portA: 'left-out', portB: 'left-in' }, { a: 'a', portA: 'right-out', portB: 'right-in' } ]
```

The transform is the same in all three. With `meeting`, every other pair that
fits and stands together within both ports' tolerances, once `b` is there,
gets its `connect` entry in the edits, and `joined` lists every pair, the one
asked for first. `true` looks at the other ports of `a`; a list of placed
bricks looks at theirs as well, `a` first and then in the list's order. A
port of `b` is joined once, and the ports a placed brick lists in `taken` are
left alone. `meetingPorts` and `joinPorts` are the two steps of it, for a
host that wants to choose.

### Heights

A port's `position[1]` is measured from the brick's own ground: the plane
y = 0 of the brick's frame, which is the same plane the fragment's nodes
count their heights from. For a floor-standing brick that plane is the floor
it stands on, so a belt 0.8 m up has ports at y = 0.8.

Placing a brick moves that plane. `transform.at[1]` is how far the brick's
ground is above the site's, and a port's height in the site is
`at[1] + position[1]`. `place` makes two ports meet in all three
directions, so a brick snapped to a higher port is lifted whole. Its
fragment does not change: nothing is stretched, and no leg grows.

```ts run
// A straight on a mezzanine: its ground is 2.2 m up, its belt 3 m.
const up: PlacedBrick = { instance: 'up', brick: instantiateBrick(straight), at: [0, 2.2, 0], rotate: 0 };

// The same floor-standing brick snapped to its out port is lifted to match.
const lifted = place(up, 'out', { instance: 'next', brick: instantiateBrick(straight) }, 'in');
console.log(lifted.transform); // { at: [ 4, 2.2, 0 ], rotate: 0 }: its ground is 2.2 m above the floor

// A brick that should stand on the floor and reach up needs its height as a parameter.
const tall: Brick = {
  ...straight,
  id: 'straight-tall',
  params: { type: 'object', properties: { height: { type: 'number', title: 'Belt height (m)', default: 0.8, minimum: 0.3, maximum: 6 } } },
  bind: [
    { node: 'belt', pointer: '/path/start/1', param: 'height' },
    { port: 'in', pointer: '/position/1', param: 'height' },
    { port: 'out', pointer: '/position/1', param: 'height' },
  ],
};
const standing = place(up, 'out', { instance: 'next', brick: instantiateBrick(tall, { height: 3 }) }, 'in');
console.log(standing.transform); // { at: [ 4, 0, 0 ], rotate: 0 }: on the floor, with its belt at 3 m
```

So a host that draws supports has two honest choices for a lifted brick: draw
them from `at[1]` down to the floor, or offer a brick with a height
parameter and set it from the port it is snapped to (the port's height in the
site, less the height the site's floor is at). `nearestSnap` measures in
three dimensions, so a port 2 m overhead is 2 m away.

### Editing the site

`applyPlacement(site, placement)` returns a new site. The one you gave is not
changed, and what did not change is shared with it, so keeping every earlier
site for undo costs little. The same brick with the same values is one
fragment in the site however often it is placed. `removeInstance(site, id)`
takes a brick out, with its joins, and its fragment when nothing else uses
it.

Both throw a `LibraryError` for what cannot be done: an id already placed, an
id that is also one of the site's own nodes, a brick that is not there.

## Naming a node of the site

A fragment names only its own nodes. That is not enough for a brick whose
loads are bound for a station elsewhere, or whose orders are released to one:
an infeed that sends its totes to a chosen packing bench, a storage aisle
that delivers to a chosen station. A parameter of type `node` is for that. In TypeScript, write it with `nodeParam()`: `BrickParam.type` keeps its 1.0 list until 2.0.
For the same reason `p.type === 'node'` does not compile: test a parameter with
`isNodeParam(p)`, which takes a parameter from a brick or any JSON value.
Its value is the id of a node as it is in the composed site:
`"<the brick's id in the site>:<node>"` for a node of another brick
(`"pack:bench"`), or the plain id of one of the site's own nodes.

```ts run
import { composeBricks, nodeParam, nodeRefIssues } from 'openflow3d/library';

const belt = { type: 'track' as const, id: 'belt', path: { start: [0, 0.8, 0] as [number, number, number], segments: [{ straight: 2 }] } };
const feed: Brick = {
  id: 'feed',
  version: '1.0.0',
  title: 'Infeed with a destination',
  params: { type: 'object', properties: { dest: nodeParam({ title: 'Send loads to', optional: true }) } },
  fragment: { compose: 1, kind: 'fragment', nodes: [{ type: 'source', id: 'arrivals', output: 'belt', rate: 120, load: { dest: 'anywhere' } }, belt] },
  bind: [{ node: 'arrivals', pointer: '/load/dest', param: 'dest' }],
  ports: [{ id: 'out', kind: 'flow-out', key: 'belt-600', position: [2, 0.8, 0], heading: 0, tolerance, track: 'belt' }],
  models: [],
};
const bench: Brick = {
  id: 'bench',
  version: '1.0.0',
  title: 'Bench',
  params: { type: 'object', properties: {} },
  fragment: { compose: 1, kind: 'fragment', nodes: [{ ...belt, exits: ['done'] }, { type: 'sink', id: 'done' }] },
  ports: [{ id: 'in', kind: 'flow-in', key: 'belt-600', position: [0, 0.8, 0], heading: 0, tolerance, track: 'belt' }],
  models: [],
};

const toBench = instantiateBrick(feed, { dest: 'pack:done' });
console.log(toBench.nodeRefs); // [ { param: 'dest', node: 'pack:done', path: 'nodes[0].load.dest' } ]

const feedAt: PlacedBrick = { instance: 'feed', brick: toBench, at: [0, 0, 0], rotate: 0 };
let twoBricks: SiteSpec = applyPlacement({ compose: 1, kind: 'site' }, placeAt(feedAt, feedAt));
const end = instantiateBrick(bench);
console.log(nodeRefIssues(twoBricks, [toBench, end]).map((i) => `${i.path}: ${i.message}`));
// use[0]: brick "feed", placed as "feed": parameter "dest" names the node "pack:done", which the site does not have

twoBricks = applyPlacement(twoBricks, place(feedAt, 'out', { instance: 'pack', brick: end }, 'in'));
const composed = composeBricks(twoBricks, [toBench, end]);
console.log((composed.nodes[0] as { load: unknown }).load); // { dest: 'pack:done' }
```

The rules:

- A `node` parameter goes in through a `bind` entry with `param`, never
  inside a text or an expression, and only where a load is sent (a `dest`,
  one entry of a `dest` list, or a stop of a `route`) or where orders are released
  (`release.to`, `release.from` of the fragment's `demand`). The `dest` must
  be one the node's type has: a source's or a dock's `load`, an aisle's
  `fill.load`, a palletizer's `pallet`, a depalletizer's `case`. Tracks still
  join only through ports.
- It has no default and no `enum`: a library cannot know the ids of a site.
  It is in `required`, or `optional`.
- `instantiateBrick` checks the value's form only: the node is not there
  until the site is. The brick is composed alone with a sink standing in for
  each node it names, so the rest of it gets the scenario's checks, with the
  brick's own paths; `validateBrick` and `validateLibrary` do the same for a
  required `node` parameter. `nodeRefs` of the result lists what it names.
- The check comes when the site is composed. `nodeRefIssues(site, bricks)`
  lists every node a placed brick names that the site does not have, and
  `composeBricks(site, bricks)` throws a `LibraryError` with them, and
  everything else composing found, when the site does not compose. Each message names the brick, its id in the site, the parameter
  and the id. These are errors, never warnings.
- A value that is a placed brick's id rather than a node's (`"pack"`) is
  refused as well, with that brick's nodes listed: it does not say which node
  is meant.
- A host shows the nodes of the site to choose from; removing or renaming the
  brick a value points at makes the value wrong, and the next compose says
  so.

In the fragment the value is written `"/pack:done"`. The leading `/` is how
[compose](compose.md#a-fragment) reads a node of the whole site, so the site
stays a plain compose site: `composeScenario`, the `compose` command and the
MCP tool compose it too. They report a missing node with the fragment's field
(`fragments.feed-1-0-0-….nodes[0].load.dest: "/pack:done" names a node the
composed site does not have`); `composeBricks` is the one that knows the
brick and the parameter. Compose reads the form only in destinations and
order releases, and so a `node` parameter goes only there.

## Libraries

A library file names its bricks, each written out or by the relative path of
its `.json` file:

```json
{
  "$schema": "../../schema/library-v1.json",
  "format": "openflow3d-library",
  "version": 1,
  "id": "generic-conveyors",
  "title": "Generic conveyor bricks",
  "bricks": ["bricks/straight.json", "bricks/curve-left.json", "bricks/merge.json"]
}
```

| Function | What it does |
|---|---|
| `validateLibrary(json)` | Every problem with a library, with paths. Errors only. Bricks named by file are checked for their path, not opened. |
| `validateBrick(json)` | Every problem with one brick. Errors only. |
| `loadLibrary(source, read)` | Reads the library and every brick it names by file, checks it all, and gives the library with every brick written out. |
| `findBrick(library, id, version?)` | A brick by id: the version asked for, or the highest. |
| `libraryWarnings(json)`, `brickWarnings(json)` | What is odd but allowed: a parameter nothing uses, a port nothing in the library fits, a model fetched over plain http, parameters left without a basis in a brick that gives one. |
| `brickProvenance(brick)`, `libraryProvenance(library, id, version?)` | Where a brick's figures come from ([below](#where-a-bricks-figures-come-from)). |

`loadLibrary` opens no file and no URL. You give it `read(path)`, which
returns the file's JSON, parsed or as text, now or as a promise. `source` is
the library itself or the path of its file; bricks named by file are relative
to that file's folder. `read` is only ever given a relative path that stays
inside the folder: an absolute path, a URL, a `%` or a `..` that leaves is an
error before `read` is called. Those are rules about the path's text, so a
`read` over real files must also refuse a link that leads out of the folder, as
the one above does. A file that is not JSON is an error that does not quote it.

A library may not hold the same brick twice with the same id and version, nor
name the same file twice. The limits on every list and text are in
`LIBRARY_LIMITS`, with the same caps in the schema.

The example library, [`examples/library/`](../examples/library/), has nine
invented bricks: a straight, two curves, a merge, a divert, a workstation, an
infeed, an outfeed and an operator platform. They are not any maker's
equipment, and their figures are assumptions.

## Where a brick's figures come from

A parameter may say where its numbers come from, and a brick may list named
figures, each with where it comes from. Both are optional: a brick without
them validates, instantiates and warns exactly as before.

```json
{
  "params": {
    "type": "object",
    "properties": {
      "speed": {
        "type": "number", "default": 1, "minimum": 0.1, "maximum": 2,
        "basis": { "confidence": "datasheet", "source": "Belt data sheet BX-1, table 2", "date": "2026-03-01", "note": "a maximum" }
      },
      "length": { "type": "number", "default": 4, "basis": { "confidence": "model", "source": "Read from belt.glb" } }
    }
  },
  "figures": [
    { "id": "rate", "title": "Throughput", "value": 1800, "unit": "totes/h", "basis": { "confidence": "measured", "source": "Site trial, week 9" } },
    { "id": "pitch", "title": "Roller pitch", "value": 0.075, "unit": "m", "basis": { "confidence": "estimate" } }
  ]
}
```

A parameter's `basis` covers its `default`, `minimum`, `maximum` and `enum`.
A basis has the fields of an equipment record's `basis`
([equipment.md](equipment.md)) and a `note`:

| Field | |
|---|---|
| `confidence` | `"measured"` (on site), `"datasheet"`, `"estimate"` (the equipment records' words, `EquipmentConfidence`), or `"model"`: read from the 3D model, kept apart from measured. Any other word is an error with its path: `params.properties.speed.basis.confidence: "guess" is not one of …`. `BRICK_CONFIDENCE` lists them. |
| `source` | What the figure is taken from, at most 200 characters. Needed unless the confidence is `"estimate"`. |
| `date` | `YYYY-MM-DD`, a real date (not year 0000). |
| `url` | Where to read the source: https only, at most 500 characters, no user name or password, no control character or bidirectional-text mark, and a port, if any, from 1 to 65535. Named, never fetched. |
| `note` | Wording that must stay with the figure, like "a maximum". At most 200 characters. |

`figures` holds at most 64 figures. Each has an `id` (letters, digits, `_`
and `-`, different for each figure), a `title`, a `value` (a number or a
text), an optional `unit` and a `basis`, which it must have. Every limit is
refused with its path (`figures[3].basis.url`), and the schema has the same
words and caps (`BRICK_BASIS_LIMITS`).

Where it shows:

- `instantiateBrick` copies the brick's `figures` into the result's
  `figures`, and the basis of each parameter that has one into `basis`, by
  parameter name. A brick without them gives a result without those keys.
- `brickProvenance(brick)` and `libraryProvenance(library, id, version?)`
  give `{ id, version, figures, params, unsourced }`: the figures, each
  parameter's basis, and the parameters that have none.
- `brickWarnings` (and so `libraryWarnings`) gives one line for a brick
  that has a basis or figures but leaves some parameters without a basis
  (`bricks[0].params: 1 of the 2 parameters have no basis (length): …`).
  `node` parameters are ids, not figures, and are not counted. A brick that
  says nothing about its figures gets no line, so a library from before
  warns as it did.

The example library's bricks carry no basis: their figures are assumptions.

## Private libraries and signed bundles

**Models are named, never held.** A model or a thumbnail is a relative path
beside the library file, or an http or https URL with no user name or password
in it. There is no field for a file's bytes, and a `data:` URL is refused. So
a library is small text, and a private one, with its models, lives wholly
outside this repository: on your own disk or server, read through your own
`read`.

**A library can be signed.** There is no new cryptography for this. A library
is carried in a [signed bundle](bundles.md), the same file that carries a
signed model: an Ed25519 signature over everything in it, and AES-256-GCM
encryption if you ask for it.

```ts run
import { bundleLibrary, openLibraryBundle, brickDigest } from 'openflow3d/library';
import { generateSigningKeys, publicKeyFile } from 'openflow3d/bundle';

// The maker signs. Keep the private half of the keys to yourself.
const keys = await generateSigningKeys({ owner: 'Example maker' });
const { bundle } = await bundleLibrary(library, { sign: keys, author: 'Example maker', version: '1.0.0' });

// The user opens it with the maker's public key. A bundle signed by anyone else is refused.
const opened = await openLibraryBundle(JSON.stringify(bundle), { trustedKeys: [publicKeyFile(keys)] });
console.log(opened.library.bricks.length, opened.signer.keyId === keys.keyId); // 9 true

// Every brick says which key signed it, and what it was then.
const signed = opened.library.bricks[0]!;
console.log(signed.signature!.keyId === keys.keyId, brickDigest(signed) === signed.signature!.sha256); // true true
```

`bundleLibrary(library, options)` takes a library from `loadLibrary` and the
options of `createBundle`, and makes a bundle with one file, `library.json`,
with every brick written out. `openLibraryBundle(bundle, options)` checks the
signature against the keys you trust, decrypts, matches every digest, and
only then reads the library and checks it as `loadLibrary` does. The bundle's
own errors tell you what went wrong: a changed file, an unknown signer, a
wrong key.

A brick's `signature` is only a label. Anyone can write one into a file, so
trust a brick because `openLibraryBundle` returned it, never because the field
is there. It is `{ keyId, sha256 }`: the signer's key, and the
brick's digest (`brickDigest`: SHA-256 of its canonical JSON). It is a record
of a check that was made, not a signature to check again:

- only `openLibraryBundle` sets it, after the bundle's signature is verified;
- `loadLibrary` drops any `signature` it finds in a plain file, so nobody can
  claim one by typing it in;
- `brickDigest(brick) === brick.signature.sha256` tells you later that a
  brick is still what was signed.

A bundle holds the library's text. The models stay where they are: sign or
protect those with whatever serves them.

## Limits

`LIBRARY_LIMITS` holds the most a library and a brick may be: 2000 bricks in a
library; in a brick, 1000 nodes and a million characters of fragment, 64
parameters, 64 ports, 64 models and 256 `bind` entries; and a length for
every text. Past a limit is an error that names the limit, not a slow run.
Numbers must be finite everywhere: NaN and infinity are errors.

## What is not here yet

- No command line and no MCP tool. A follow-up could add
  `openflow3d library validate|list|instantiate|bundle|open` and tools for
  assistants to list bricks and place them.
- A brick's fragment may not place other fragments.
- Signal ports are matched and listed but join nothing.
- Nothing draws a brick's models: a host reads `models` and loads them its
  own way.
