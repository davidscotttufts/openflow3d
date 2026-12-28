# Fit tools

A plant's 3D model and its simulated layout rarely agree. The model has the
conveyor 40 mm higher, or the track runs beside the middle of the rollers. The
fit tools measure the model and say where the two differ, and by how much.

They are in `openflow3d/fit`. The entry is experimental: it may change in a
minor release. It works on plain numbers and triangles. It has no DOM and no
three.js, runs in Node and in the browser, and is in no page script.

Four tools:

| Tool | Function | It answers |
|---|---|---|
| Rest on a surface | `restHeight`, `restAlong` | How high would a load rest here? |
| Centre in guides | `guideCentre`, `centreAlong` | Where is the middle between the two sides? |
| Height fit | `fitHeights` | Which few heights make this track follow the model? |
| Gap report | `gapReport` | Where do layout and model disagree, and what would fix it? |

**The tools suggest. They never apply.** Every suggestion is returned as data.
Your code, or a person, decides what to change.

Units are metres, with +Y up, as in the rest of the library.

## From a model to triangles

The tools work on a `FitMesh`: positions (x, y, z per vertex) and indices
(three per triangle). There are three ways to get one.

```ts run
import { boxMesh, writeGlb } from 'openflow3d/assets';
import { buildSurfaceIndex, meshFromGlb, meshFromParts } from 'openflow3d/fit';

// An invented conveyor: rollers every 0.1 m as bars 60 mm wide, 0.8 m up,
// a guide on each side, and the floor. Boxes only.
const boxes = [boxMesh('floor', [-1, -0.1, -2], [7, 0, 2])];
for (let i = 0; i < 60; i++) boxes.push(boxMesh(`roller-${i}`, [i * 0.1 + 0.02, 0.75, -0.3], [i * 0.1 + 0.08, 0.8, 0.3]));
boxes.push(boxMesh('guide-left', [0, 0.7, -0.34], [6, 0.9, -0.32]), boxMesh('guide-right', [0, 0.7, 0.32], [6, 0.9, 0.34]));

// 1. From a GLB file's bytes. Each node's mesh is put at its place in the file.
const fromFile = meshFromGlb(writeGlb(boxes));
// 2. From the same parts without a file.
const fromParts = meshFromParts(boxes);
if (fromFile.mesh.indices.length !== fromParts.indices.length) throw new Error('the two should agree');
if (fromFile.skipped.length) throw new Error('nothing should be left out');

const index = buildSurfaceIndex(fromFile.mesh);
```

3. From your own numbers: `fitMesh(positions, indices)` checks them and makes
   the mesh. From three.js, pass a geometry's position array (in world
   coordinates) and its index. The fit tools never import three.js themselves.

`meshFromGlb` reads plain GLB files: triangle lists, strips and fans, with
float or quantized positions, and instanced copies
(`EXT_mesh_gpu_instancing`). It does not decompress. A file with Draco or
meshopt data throws and says so; decompress it first (see
[assets.md](assets.md)). Skins and animations are ignored: the model is read as
it stands in the file. `skipped` lists what was left out (lines, points, and
extensions the file uses that the reader does not know), and `parts` says which
triangles came from which named node.

A file that is not sound is refused, with the reason: a node with two parents,
an accessor that does not fit its buffer view, a stride shorter than one
element, a negative offset, a mode glTF does not define, a value where glTF has
a list, an extension the file needs and the reader does not read, or a node
whose `matrix` is not 16 finite numbers (or whose `translation`, `rotation` or
`scale` is not 3, 4 or 3 finite numbers; the error names the node), or a node
or instanced copy whose place, multiplied with the nodes above it, overflows
the range of numbers (the error names it). A node whose instanced copies number
0 draws nothing, and its primitives are not read.

A file is also refused, before any vertex is made, when what it would make is
too much (each with a `meshFromGlb:` reason):

| Cap | Why |
| --- | --- |
| 20 million triangles (`FIT_LIMITS.maxTriangles`) | what `buildSurfaceIndex` takes |
| 60 million vertices (3 × that) | a file of unshared corners at the triangle cap |
| 250,000 instanced copies (`EXT_mesh_gpu_instancing`) in a file | a copy takes as little as 3 bytes of a file |
| 1,000,000 primitives met in the scene | a file that names many empty primitives |
| nodes nested more than 256 deep | the reader follows the tree down one call a level, and a deeper chain could use up its stack |
| 192 MiB of vertices and triangles (12 bytes a vertex, 13 a triangle), or 8 times the file's size for a file over 24 MiB | the arrays are made once, at full size |

The last cap is what keeps a small file from asking for much memory: a 1 MB
file naming a 240-vertex mesh 250,000 times, as copies or as plain nodes, would
make 60 million vertices (about 720 MB), and is refused; a file under 24 MiB
makes at most about 8 million triangles with their vertices, 192 MiB. The cap
bounds that output: the reader's peak memory, with each primitive's own
triangles that it copies from, can be about 1.7 times as much. A large site
model holds its vertices in the file, so its arrays grow with the file: of 125
real models read to set the cap (up to 232 MB; the meshopt-compressed ones were
left out, as `meshFromGlb` asks for them decompressed), the largest made 473 MiB
from a 106 MB file, 4.5 times its size, and every one is read under the cap.

### Which way a triangle faces

A load rests on a surface that faces **up**. The underside of a slab is not a
place to rest, so `down` and the rest tools leave it out. A triangle's front is
the side its corners run counter-clockwise on, as in glTF and three.js.

- A mirroring scale (one or three negative factors) keeps fronts in front.
- A double-sided material counts from both sides.
- Some CAD exports wind triangles the wrong way round. Then the tools find
  nothing, and say why: `undersides` is above 0 in a rest result and true in
  the gap report's `uncovered` entry. Mark the material double-sided, or pass
  `{ twoSided: true }` to `fitMesh(positions, indices, options)`.
- Some exports mark **every** material double-sided although the triangles are
  wound correctly. Then undersides count again. If you trust the winding, drop
  the mark: `fitMesh(mesh.positions, mesh.indices)`.

### Where the model stands

A model is often in millimetres, with Z up, and somewhere else in the hall.
`meshFromGlb(data, placement)`, `meshFromParts(parts, placement)` and
`placeMesh(mesh, placement)` take the same fields as a model's entry in
models.json: `scale`, `up`, `rotation`, `rotateY` and `offset`, applied in the
same order. So a mesh placed here lies where the 3D view draws the model. A
test compares the two (`test/fit.test.ts`).

### The index

`buildSurfaceIndex(mesh)` lays a grid over the floor plan and notes each
cell's triangles. A cast straight down then looks at one cell. Building it is
linear in the number of triangles.

- `index.down(x, z, below?, above?)` is the height of the highest surface
  under the point, or null. With `below` and `above`, only surfaces between
  them count. So a roof or a mezzanine over the conveyor is skipped.
- `index.underside(x, z, below?, above?)` is the same for surfaces that face
  down.
- `index.ray(origin, direction, maxDistance?)` is the first hit of any ray, or
  null.

## Rest on a surface

One cast straight down is not enough on a roller conveyor: it may fall between
two rollers. `restHeight` casts over a short **footprint** (0.4 m long, 33
casts) and answers where a flat-bottomed load would rest on what it found.

```ts run
import { restAlong, restHeight } from 'openflow3d/fit';

// Straight down at x = 0.1 there is a gap between two rollers: only the floor.
const gap = index.down(0.1, 0);
// Over a footprint along the direction of travel: the tops of the rollers.
const rest = restHeight(index, 0.1, 0, { direction: [1, 0] });
if (gap === null || Math.abs(gap) > 1e-6) throw new Error(`the gap should show the floor, not ${gap}`);
if (rest.y === null || Math.abs(rest.y - 0.8) > 1e-4) throw new Error(`a load rests at 0.8, not ${rest.y}`);

// Along a path, every 0.25 m. `y` is null where nothing carries a load.
const along = restAlong(index, [[0.5, 0.8, 0], [5.5, 0.8, 0]]);
if (along.some((sample) => sample.y === null || Math.abs(sample.y - 0.8) > 1e-4)) throw new Error('0.8 all along');
```

How it decides:

- The load rests on the **highest points** under it: a straight edge laid on
  the heights found (their upper hull). This is right on rollers and on a
  slope.
- Nothing steeper than about 35° counts as a support. The flank of a roller
  is not one.
- The casts seldom land on the very top of a roller, so the tool climbs from
  each support to its top with a few more casts.
- Where the surface ends (the end of a conveyor, the edge of a hole), the
  edge is carried on at the slope of the last supports, but no further than a
  quarter of the footprint. Beyond that the answer is `y: null`.
- With `direction`, the footprint is a line along it, which stays between
  side guides. Without it (a station), it is a cross: one line along x, one
  along z.

Options:

| Option | Default | Meaning |
|---|---|---|
| `near` | none | About where the surface is expected. Only surfaces from `near − below` to `near + above` count. `restAlong` takes `"path"` (each point's own height, the default), `"any"` or a number |
| `above`, `below` | 0.5 | The height window around `near`, metres |
| `span` | 0.4 | Length of the footprint, metres. 0 is one cast |
| `casts` | 33 | Casts along the footprint |
| `direction` | none | Direction of travel in the plan, `[x, z]` |
| `quantile` | none | Take this quantile of the heights instead of resting on the highest points |
| `step` | 0.25 | `restAlong` only: distance between samples, metres |

The result also has `coverage` (the share of casts that met a surface) and
`spread` (highest minus lowest height found), `undersides` (the share of casts
that met only a surface facing down) and `atEdge`.

`atEdge` is true when the height found is within 50 mm of the end of the window
(`near + above` or `near − below`). It may then belong to something else. With
storage levels 0.7 m apart, a window of 0.5 m can reach the level above. Use a
smaller window there, less than half the distance between the levels.

Two things to know:

- **A load bridges a dip.** Where a level stretch meets a ramp, a 0.4 m load
  rests on both and its middle is above the surface: up to 15 mm at a bend of
  0.15 m per metre. A shorter `span` bridges less.
- **Noise reads high.** Resting on the highest points of a noisy scan reads
  about one and a half times the noise too high on a flat belt. For a flat,
  level belt use `quantile: 0.5`, the median.

## Centre in guides

`guideCentre(index, point, direction)` sends level rays to the left and to the
right of travel, a little above the point, and measures the nearest side each
way.

```ts run
import { centreAlong, guideCentre } from 'openflow3d/fit';

// A point 0.1 m to the right of the middle. Travelling along +x, right is +z.
const centre = guideCentre(index, [3, 0.8, 0.1], [1, 0]);
// The clear width is 0.64 m, and the point should move 0.1 m to its left.
if (centre.width === null || Math.abs(centre.width - 0.64) > 1e-4) throw new Error(`width ${centre.width}`);
if (centre.offset === null || Math.abs(centre.offset + 0.1) > 1e-4) throw new Error(`offset ${centre.offset}`);

const middles = centreAlong(index, [[0.5, 0.8, 0.1], [5.5, 0.8, 0.1]]);
if (middles.some((sample) => sample.centre === null || Math.abs(sample.centre[2]) > 1e-4)) throw new Error('the middle is z = 0');
```

`offset` is how far to move the point **to its right** to centre it; a
negative number means to its left. `move` is the same as a vector in the plan.
`left` and `right` are the distances to each side, and `width` their sum.

When a side is missing within `reach` (1.5 m), that side, `width`, `offset`
and `move` are null. A conveyor without guides gives no centre. A side counts
when most of the rays met it, so one ray that slips through a slot does not
move the middle.

The point should lie on the conveying surface and between the sides. The rays
start 20 mm to 100 mm above it (`heights`), which is over the rollers and
under the top of a low guide. For a low guide, lower the second number.

If sides are found at few places, the sides are probably lower than the rays.
Many conveyors have side frames that end at the roller tops, or a centimetre or
two above them. Try `heights: [0.01, 0.04]`, or look just below the tops, at the
ends of the rollers: `heights: [-0.05, -0.01]`. `width` is then the length of
the rollers.

A lane without guides may still have something on both sides: a wall, or the
next line. Give `maxWidth` to rule that out. Sides further apart than that
give a `width`, but no `offset` and no `move`.

## Height fit

`fitHeights(index, points, { tolerance })` samples the resting height along a
path and keeps the fewest points that follow it within the tolerance (the
method of Douglas and Peucker, measured in height).

```ts run
import { fitHeights } from 'openflow3d/fit';

// The layout has the track 60 mm too low.
const proposal = fitHeights(index, [[0.5, 0.74, 0], [5.5, 0.74, 0]], { tolerance: 0.01 });
// A level conveyor needs two points, both at 0.8.
if (proposal.points.length !== 2) throw new Error(`${proposal.points.length} points`);
if (proposal.points.some((p) => Math.abs(p.y - 0.8) > 1e-4)) throw new Error('0.8 at both ends');
```

The result has `points` (each with `s`, the distance along the path, `y`, and
`point`, the path's own x and z with the proposed height), `maxError` (never
more than the tolerance), `samples`, `found` and `maxChange`. Stretches with no
model under them are bridged by a straight line. With no model under the whole
path, `points` is empty.

`lift` is added to every height. Use it when a track runs above the model's
surface by a fixed amount. `simplifyHeights(samples, tolerance)` is the same
reduction for your own list of heights.

The fit changes heights only. It keeps the path's line in the plan.

## The gap report

`gapReport(index, items, options)` compares a whole layout with the model.

An item is one thing of the layout: `{ id, kind, points }`, where `kind` is
`"track"` (two or more points along its path), `"station"` or `"storage"` (one
point). `scenarioItems(scenario)` makes the list from a scenario: every track
and sorter with its path, every station and workstation at its position, and
every storage aisle at its position (its foot on the floor).

```ts run
import { gapReport, type FitItem } from 'openflow3d/fit';

const layout: FitItem[] = [
  // 50 mm too low and 40 mm to the right of the middle.
  { id: 'infeed', kind: 'track', points: [[0.5, 0.75, 0.04], [5.5, 0.75, 0.04]] },
  // A station 30 mm above the rollers.
  { id: 'pack-1', kind: 'station', points: [[3, 0.83, 0]] },
  // A track where the model has nothing.
  { id: 'planned', kind: 'track', points: [[0, 0.8, 1.5], [6, 0.8, 1.5]] },
];
const before = JSON.stringify(layout);
const report = gapReport(index, layout, { tolerance: 0.02 });

const found = report.gaps.map((g) => `${g.id} ${g.direction} ${Math.round(g.distance * 1000)} mm: ${g.suggestion.change}`);
const want = ['infeed up 50 mm: move', 'infeed left 40 mm: shift', 'pack-1 down 30 mm: move'];
if (found.join('; ') !== want.join('; ')) throw new Error(found.join('; '));
if (report.uncovered.map((u) => `${u.id} ${u.length} m`).join() !== 'planned 6 m') throw new Error('one track has no model');
// Nothing was applied.
if (JSON.stringify(layout) !== before) throw new Error('the layout must be untouched');
```

The report has:

| Field | Contents |
|---|---|
| `gaps` | Each place that is off by more than the tolerance: `id`, `kind`, `direction` (`up`, `down`, `left` or `right` of travel: the way the node should go), `distance`, the stretch `from`/`to` along the track, the point `at` and the `vector` from layout to model, `atEdge` (a height at the end of the window, so perhaps another surface) and a `suggestion` |
| `uncovered` | Tracks, or stretches of them at least `minUncovered` long (0.5 m), and positions with no model under them. `undersides` is true when the model has only surfaces that face down there |
| `surfaces` | Model surfaces that look like conveyors and have no track: see below |
| `items` | One line per item: samples, how many found a surface and both guides, and the largest difference in height and sideways |
| `truncated` | True when a list was cut at `FIT_LIMITS.maxFindings` |

A suggestion is one of:

| `change` | Fields | Meaning |
|---|---|---|
| `move` | `by: [x, y, z]` | Move the whole node. Given when the difference is the same all along |
| `heights` | `points` | Give the track these heights (a height fit at half the tolerance) |
| `shift` | `right`, `from`, `to` | Move that stretch of the track `right` metres to the right of travel (negative: left) |

When a track is off by one amount from end to end, the report has one gap for
it and one suggestion. When it is off in places, each stretch is its own gap.

Heights are compared at the layout's own height: the model's surface is looked
for within `above` and `below` (0.5 m each) of it. A track more than that from
the model is reported as uncovered, not as a gap. `lift` says how far above the
model's surface the layout's heights are meant to be.

Sideways, a track is compared with the middle between the model's guides
(`guides: false` turns that off). Where a side is missing nothing is reported:
many conveyors have no guides.

## Surfaces that look like conveyors

The last part of the report is **a guess**, and the report says how unsure it
is. `conveyorLikeSurfaces(index, knownPaths, options)` is the same on its own.

It looks for strips in the model that are at least 2 m long, 0.25 m to 1.6 m
wide, at least three times as long as wide, 0.3 m to 3 m above the floor,
without a step, and not within 0.75 m of a known track. Each has a `centre`,
`length`, `width`, `heights`, `direction`, `bent`, `area`, a `confidence` and
its `reasons` in words.

It works from shape alone. So:

- It **cannot tell a belt from a walkway, a shelf or a workbench.** They are
  all long, narrow and level.
- `confidence` is a rank, not a probability. It is never above 0.8. Gaps
  across the strip, as between rollers, raise it; a closed surface, a bend or
  a great width lower it.
- It sees the highest surface within the heights. A conveyor under a
  mezzanine or under another conveyor is missed, unless `heights` is set
  below the upper one.
- A bent or branching strip is measured from its area and outline, which is
  rougher. A whole network of joined conveyors may come out too wide and be
  dropped.

On the invented hall of `test/fit.test.ts` (three roller lines, a belt with a
corner, a workbench, a walkway overhead, a table and a pallet, with tracks on
two of the lines), it lists four surfaces: the roller line without a track
(0.8), the walkway (0.6), the workbench (0.6) and the bent belt (0.45). Two of
the four are conveyors. The table and the pallet are not listed. Treat the
list as places to look at, not as findings.

## How accurate it is

Measured on invented models with known answers (`test/fit.test.ts`,
`test/helpers/fit-model.ts`): a roller conveyor of square bars on edge every
0.1 m (29 mm gaps), with a ramp of 0.15 m per metre, side guides, a stretch
of 0.8 m without rollers, and every corner of the model moved by normal noise.
The figures are the tests' limits; the measured values are below them.

| | No noise | 1 mm noise | 2 mm noise |
|---|---|---|---|
| Resting height, half of the samples within | 0.2 mm | 1 mm | 2 mm |
| Resting height, 95% within | 1 mm | 3 mm | 5 mm |
| Resting height, all within (away from the dip) | 3 mm | 6 mm | 10 mm |
| Middle between guides, all within | 0.2 mm | 3 mm | 6 mm |
| Suggested lift for a track 50 mm low, within | 0.5 mm | 1.5 mm | 2.5 mm |
| Suggested shift for a track 40 mm off, within | 0.2 mm | 1.2 mm | 2.2 mm |

At the foot of the ramp the resting height is up to 15 mm above the surface,
because a load bridges the dip (see above). The hole is found to within 0.1 m
at each end. In each case the suggestions, applied by hand in the test, leave
an empty report.

These are figures for invented models. A real scan has other faults (holes,
doubled surfaces, loose parts) that these tests do not have.

## How long it takes

On an invented hall of 998 448 triangles (64 roller lines of 100 m, 1 mm of
noise; `test/fit-large.test.ts`), on a laptop:

| Step | Time |
|---|---|
| Building the index | 0.06 s to 0.3 s |
| 100 000 casts straight down | 0.04 s to 0.2 s |
| A gap report over 60 tracks (6 km, 23 940 samples), with the search for conveyor-like surfaces over 110 m × 109 m | 0.8 s to 5 s |

The lower figure is on a quiet machine, the higher with other work running.
In that report every track's offset is found, and the suggested moves are
right to under a millimetre.

## Limits

`FIT_LIMITS` holds the sizes the tools refuse to go past: 20 000 000
triangles, 16 000 000 cells of an index or raster, 1 000 000 samples along a
path, 100 000 points of a path, 100 000 items, and 100 000 entries per list
of a report (the report sets `truncated` when it stopped there). A number that
is not finite throws a `RangeError`.

## What it does not do

- It does not change a scenario. Applying a suggestion is your code.
- It does not move a track in the plan to follow the model's line, only its
  heights and a sideways shift between guides.
- It does not read Draco or meshopt files, sparse accessors, skins or
  animations.
- It does not recognise equipment. "Looks like a conveyor" is shape only.
- A storage aisle is checked at its position only, not level by level.
