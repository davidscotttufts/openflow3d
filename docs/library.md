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
| `type` | `"number"`, `"integer"`, `"boolean"` or `"string"`. |
| `title`, `description` | For the input a host draws. |
| `default` | The value when none is given. A parameter without one must be in `required`. |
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
| `pointer` | Where the value goes, from the brick's root: under `/fragment` (anything but its `compose` and `kind`) or a port's `position` or `heading` (`/ports/1/position/0`, `/ports/1/heading`). |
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
validator over its nodes. So a brick that instantiates also composes.

## Ports

| In a port | Meaning |
|---|---|
| `id` | The port's name in the brick: letters, digits, `_` and `-`. |
| `kind` | `"flow-in"`, `"flow-out"`, `"mount"` or `"signal"`. |
| `key` | What fits what, like `"belt-600"`. You choose the keys of your library. |
| `position` | Where the port is, `[x, y, z]` in metres in the brick's own frame, y up. |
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
| `place(a, portA, b, portB)` | Where brick `b` goes so its port meets a port of the placed brick `a`, and the edits of the site. |
| `placeAt(b, transform)` | A brick placed on its own, joined to nothing: the first brick of a site. |
| `nearestSnap(placed, candidate, placement, maxDistance)` | The nearest place a dragged brick would click into. |
| `meetingPorts(placed, candidate)` | The ports of a placed brick that already meet another's, within tolerance. |
| `joinPorts(a, portA, b, portB)` | The `connect` entries that join two ports. |
| `applyPlacement(site, placement)` | A new site with the placement added. |
| `removeInstance(site, instance)` | A new site without a placed brick. |
| `placedBricks(site, bricks)` | The bricks placed in a site, with where they are and the ports already joined. |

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

When a dragged brick lands on two ports at once (a straight dropped into a
gap), `place` joins the pair it was given. `meetingPorts` lists the others,
and `joinPorts` gives their `connect` entries to add to the placement.

### Editing the site

`applyPlacement(site, placement)` returns a new site. The one you gave is not
changed, and what did not change is shared with it, so keeping every earlier
site for undo costs little. The same brick with the same values is one
fragment in the site however often it is placed. `removeInstance(site, id)`
takes a brick out, with its joins, and its fragment when nothing else uses
it.

Both throw a `LibraryError` for what cannot be done: an id already placed, an
id that is also one of the site's own nodes, a brick that is not there.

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
| `libraryWarnings(json)`, `brickWarnings(json)` | What is odd but allowed: a parameter nothing uses, a port nothing in the library fits, a model fetched over plain http. |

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
