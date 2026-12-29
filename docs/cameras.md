# Cameras: camera views and coverage

`openflow3d/cameras` puts a site's cameras into the twin. They can be
security cameras, cameras that track loads or vehicles, inspection cameras
on a station, or a camera carried by a vehicle or a lift. You can:

- see each camera in 3D and on the plan, with its view cone;
- click one to see exactly what it sees, and go back to where you were;
- show every camera at once, small, in a grid;
- work out which floor each camera covers, where the blind spots are, and
  which cameras see which equipment ("is every lift seen by two cameras?").

It is a separate entry point, loaded only when a page asks for it: nothing of
it is in `openflow3d.js`. **Experimental (v1.x).**

When a camera has live video, its view gets a switch: the simulated picture,
the real video, the two blended, or split by a slider. The two line up
exactly, because the camera's pose and lens can be solved from a few clicked
points and a checkerboard ([Live video](#live-video), [Lining up](#lining-up)).
Cameras placed from a real site's photos, and the assistant planning where
cameras should go, come later.

## The cameras file

The cameras live in their own file beside the scenario, as the operations
file does. The scenario format is unchanged: a scenario knows nothing of its
cameras, and every tool that reads scenarios reads it as before. Its JSON
Schema is [`schema/cameras-v1.json`](../schema/cameras-v1.json).

```json
{
  "$schema": "../schema/cameras-v1.json",
  "cameras": 1,
  "scenario": "Example camera site",
  "zones": [
    { "id": "picking", "name": "Picking", "polygon": [[-11, -7], [-3, -7], [-3, 7], [-11, 7]] }
  ],
  "occluders": [{ "type": "wall", "from": [-11, 9.5], "to": [17, 9.5], "height": 6 }],
  "list": [
    { "id": "sec-west", "name": "West door", "kind": "security", "position": [-11, 4, -8.5], "target": [-4, 0, 0], "lens": { "fov": 70 } },
    { "id": "trk-aisles", "kind": "tracking", "position": [-2, 6, 0], "pan": 0, "tilt": -55,
      "mount": { "type": "ptz", "pan": [-60, 60], "tilt": [-80, -10], "zoom": [1, 6] } },
    { "id": "ins-pick1", "kind": "inspection", "position": [-7.2, 2.6, -1.4], "target": [-7.2, 0.8, -3],
      "lens": { "fx": 1400, "fy": 1400, "cx": 960, "cy": 540, "width": 1920, "height": 1080,
                "distortion": { "model": "brown", "k1": -0.1, "k2": 0.02 } } },
    { "id": "amr0-front", "kind": "other", "mount": { "type": "attached", "to": "amr/0", "offset": [0.4, 1.1, 0] }, "tilt": -10 }
  ]
}
```

Each camera has:

| Field | What it is |
|---|---|
| `id` | Unique in the file. |
| `name` | Shown in labels, the list and the bar. Default: the id. |
| `kind` | `security`, `tracking`, `inspection` or `other`. It sets the colour, and security cameras are sensitive by default. |
| `position` | `[x, y, z]` in metres, y up, as in the scenario. Required, unless the camera is attached. |
| `target` | A point it looks at. Or give `pan` (degrees from +x towards +z, as a scenario's `yaw`) and `tilt` (degrees up, −90 straight down). `roll` turns the picture (degrees, clockwise as seen from behind the camera). |
| `lens` | `fov` (the vertical field of view, degrees; default 60), or the intrinsics `fx fy cx cy` (in pixels) of a `width × height` picture (default 1920 × 1080). `distortion` is `{ "model": "brown", k1, k2, k3, p1, p2 }` (OpenCV's) or `{ "model": "fisheye", k1…k4 }` (OpenCV's fisheye, which also covers more than 180°). `near` is the near clip distance in metres. |
| `mount` | `{ "type": "fixed" }` (the default); `{ "type": "ptz", pan, tilt, zoom }`, a pan-tilt-zoom head with `[min, max]` limits; or `{ "type": "attached", "to", "offset" }`, carried by equipment, with an offset in its frame (x ahead, y up, z to its right). |
| `range` | How far it sees usefully, in metres (default 30), for coverage. |
| `zone` | The zone it watches, for the grid's filter. |
| `stream` | An id or URL of its video, kept for later. |
| `sensitive` | Leave it out of anything that leaves the page (see below). The default is true for security cameras and false for the others. |

`to` names equipment in the scenario:

- a node, such as `"pick1"`;
- a fleet vehicle, `"amr/0"`;
- an aisle's lift, `"A1/lift/0"`;
- an aisle's shuttle on a level, `"A1/shuttle/3"`.

The attached camera moves with it.

`zones` are named floor polygons, `[x, z]` points in metres, which coverage
reports on. `occluders` are walls (`from`, `to`, `height`, `thickness`) and
boxes (`centre`, `size`, `yaw`, `base`) that block the view and are not in
the scenario.

`validateCameras(file, scenario)` checks the file against its scenario and
names each problem by its path. It first checks the scenario, giving any of
its problems under `scenario.`. Fields at the top of the file are named from
the root (`$.cameras`, `$.scenario`), as `validateScenario` names them; the
rest by their place (`list[3]`, `zones[0]`). For example:

- `list[3].kind: must be one of security, tracking, inspection, other (did you mean "security"?)`;
- `list[5].mount.to: unknown equipment "pik" (did you mean "pick"?)`;
- `list[2].lens.distortion: folds back before the picture's corners`;
- `list[4].mount.pan: the camera points at pan 100°, outside its limits [-45, 45]`.

The lens follows the same convention as the frames of
[`openflow3d/synth`](synth.md):

- `fy = height / 2 / tan(fov / 2)`, `fx = fy`, and the principal point is the
  picture's centre;
- a point at `(x, y, z)` in the camera's frame (x right, y down, z ahead)
  falls on pixel `u = fx·x/z + cx`, `v = fy·y/z + cy`.

So intrinsics calibrated for a real camera can be pasted in as they are.

## Sensitive cameras

Where the security cameras are, and what they see, can matter to a site's
security. So a camera that is `sensitive` (every security camera, unless the
file says `"sensitive": false`) stays in the page that shows it. It is left
out of everything that sends cameras elsewhere, unless the host turns it on:

| Path | Sensitive cameras | How the host turns them on |
|---|---|---|
| `camerasForExport`, `exportCameras`, the editor's Export | left out | `includeSensitive: true` |
| `openflow3d build --cameras` pages | left out | `--include-sensitive-cameras` (`includeSensitiveCameras` in `buildScenePage`) |
| Share sessions (`attachView` of `openflow3d/share`) | while you look through one, and while the view glides away from one to another camera, the others see where you were before | `attachView(session, view, { sensitiveCameras: true })` |
| The `camera_coverage` MCP tool | left out; the answer says how many (`sensitiveLeftOut`) | start the server with `OPENFLOW3D_MCP_SENSITIVE_CAMERAS=1` |
| `cameraCoverageAnswer`, for an in-page assistant | left out | `includeSensitive: true` in its context (set by the page, not by the assistant's arguments) |
| USD (`cameraPrimsUsda`, `animatedCamerasUsda`, `exportUSDZWithCameras`) | left out | `includeSensitive: true` |

Live video never leaves the page at all, for any camera: see
[Live video](#live-video).

In the page itself, sensitive cameras are drawn and can be looked through,
because that is the page that has the file. `attachCameras(view, file, {
hideSensitive: true })` leaves them out there too. `cameraCoverage` and
`visibilityMatrix` count them unless given `includeSensitive: false`, because
a site's own planning needs them.

## Cameras in a FlowView

<!-- ts-prelude
import type { ScenarioSpec, Timeline } from 'openflow3d';
import type { CamerasFile, RgbaImage } from 'openflow3d/cameras';
import type { FlowView } from 'openflow3d/three';
declare const container: HTMLElement;
declare const timeline: Timeline;
declare const scenario: ScenarioSpec;
declare const view: FlowView;
declare let camerasFile: CamerasFile;
declare const host: { videoToken(): Promise<string> };
declare const pictures: RgbaImage[];
declare const clicks: Map<RgbaImage, [number, number][]>;
-->

```ts
import { FlowView } from 'openflow3d/three';
import { attachCameras, openCameraGrid } from 'openflow3d/cameras';

const view = new FlowView({ container, source: timeline });
const cams = attachCameras(view, camerasFile, { scenario });

await cams.enter('sec-west');   // glide into its view (about 1 s)
await cams.back();              // and back to exactly where you were
openCameraGrid(cams);           // every camera, small
```

- **Drawing.** Each camera is a small body with its view cone, coloured by
  kind (security red, tracking blue, inspection green, other grey), with its
  name over it. The cone follows the lens's distortion. `setVisibility`
  switches between `'shown'`, `'hidden'` and `'hover'`. With `'hover'`,
  bodies are always drawn; a cone and label appear only for the camera under
  the pointer or focused in the list. Attached cameras move with their
  equipment every frame.
- **Camera View.** Clicking a camera, or pressing its button in the list,
  glides the view to the camera's exact position, direction and lens. The
  glide takes about a second and is eased. With reduced motion (the view's
  `reducedMotion`, which follows `prefers-reduced-motion`) it jumps at once.
  - A bar names the camera and its kind, with Back; Escape also goes back.
    It runs along the bottom of the view, centred, so it stays clear of a
    page's own toolbar at the top; `barPosition: 'top'` puts it at the top.
    Either way it stays inside the view and wraps when the view is narrow.
    The live video's banner sits just above it (just below a top bar).
  - The area outside the camera's picture is dimmed when the canvas has
    another shape.
  - The camera's projection, off-centre principal point and different `fx`
    and `fy` included, is set exactly. So picking loads, people and machines
    works inside the camera's view as it does in the orbit view.
  - Back glides home, then puts every value back as it was: the view mode,
    including the plan view and its zoom, the camera, the orbit target and
    the controls.
  - If the host switches the view (`setView`) during a camera view, the
    camera view gives way.
  - `clicks: false` (or `setClicks(false)` later, while a tool of the page
    picks points, say) leaves a press on a camera's body to the view and the
    page; the list's buttons still enter.
- **Keyboard and screen readers.** A list of the cameras, one button each, is
  in the page for screen readers. It appears on screen when it has keyboard
  focus. Each button says the camera's name, its kind and what it sees: pass
  `describe`, for example from `visibilityMatrix`. Entering and leaving a
  camera are announced.
- **PTZ.** `setPtz(id, { pan, tilt, zoom })` turns a PTZ head within its
  limits, in the view and in the drawing.
- **Grid.** `openCameraGrid(layer, { kinds, zone, fps, budgetMs })` shows
  every camera as a small tile, filtered by kind and zone; clicking a tile
  flies in. Tiles are drawn into one shared render target.
  - It draws at most `fps` rounds a second (default 4).
  - Each animation frame draws only as many tiles as fit in `budgetMs`
    (default 8 ms); the rest wait for the next frame. So the view stays
    smooth with dozens of cameras.
  - It needs the WebGL renderer, as `new FlowView` makes by default.
- **Coverage on the floor.** `showCoverage(cameraCoverage(file, { sim }))`
  tints the floor:
  - blind spots in the warm heat colour;
  - floor seen by one camera pale;
  - floor seen by two or more in teal.

  With `{ camera }`, it shows only that camera's footprint.

## Coverage, blind spots and who sees what

```ts run
import { Simulation, buildScenario } from 'openflow3d';
import { cameraCoverage, camerasForExport, cameraCoverageAnswer, everySeenBy, validateCameras, visibilityMatrix, type CamerasFile } from 'openflow3d/cameras';

// An invented site: one storage aisle, its output conveyor and a pick station.
const scenario = {
  version: 1 as const,
  name: 'Small camera site',
  seed: 1,
  duration: 600,
  nodes: [
    { type: 'aisle' as const, id: 'A1', position: [0, 0, 0] as [number, number, number], levels: 6, bays: 12, lifts: 2, output: 'out' },
    { type: 'track' as const, id: 'out', path: { start: [-2.6, 0.8, 0.4] as [number, number, number], heading: 180, segments: [{ straight: 4 }] }, speed: 1, exits: ['pick'] },
    { type: 'station' as const, id: 'pick', position: [-7.2, 0.8, 0] as [number, number, number], processTime: 10, output: 'done' },
    { type: 'sink' as const, id: 'done' },
  ],
};
const file: CamerasFile = {
  cameras: 1,
  zones: [
    { id: 'north', name: 'North of the aisle', polygon: [[3, -6], [12, -6], [12, -1.5], [3, -1.5]] },
    { id: 'south', name: 'South of the aisle', polygon: [[3, 1.5], [12, 1.5], [12, 5], [3, 5]] },
  ],
  list: [
    // South of the racks, looking north across them: the floor behind them is hidden.
    { id: 'sec-south', name: 'South wall', kind: 'security', position: [7.5, 2.5, 6], target: [7.5, 0, -4] },
    { id: 'trk-front', name: 'Aisle front', kind: 'tracking', position: [-1.5, 5, 0], target: [1, 0, 0] },
  ],
};
console.log(validateCameras(file, scenario)); // []

const sim = new Simulation({ seed: 1 });
buildScenario(sim, scenario);
const cover = cameraCoverage(file, { sim });
for (const z of cover.zones) console.log(z.name, `${Math.round(z.share * 100)}% seen`);
// North of the aisle 33% seen   (the rack hides it from the security camera; only the tracking camera sees some)
// South of the aisle 69% seen
console.log(cover.blindSpots[0]); // { zone: 'north', area: 27.25, centre: [8.97, -3.73], bounds: [5.5, -6, 12, -1.5] }

const m = visibilityMatrix(file, sim);
console.log(m.equipment.find((e) => e.id === 'A1/lift/0')?.cameras); // [{ id: 'trk-front', share: 1 }]
console.log(everySeenBy(m, 2, 'lift').ok); // false: each lift is seen by one camera

// What an assistant gets: the security camera is left out unless the host allows it.
const answer = cameraCoverageAnswer({ group: 'lift', atLeast: 2 }, { scenario, cameras: file });
console.log(answer.sensitiveLeftOut, answer.cameras.map((c) => c.id)); // 1 [ 'trk-front' ]
console.log(camerasForExport(file).list.map((c) => c.id)); // [ 'trk-front' ]
```

`cameraCoverage(file, { sim })` lays a grid of floor cells over the site
(0.5 m by default, `cell`) and, for each camera and cell, asks two
questions. A grid over `maxCells` (400,000) is refused; `cell: 'auto'` keeps
0.5 m where it fits and otherwise takes the smallest larger cell, in whole
centimetres, that does (0.51 m for a 320 m square hall), up to the 100 m
largest cell: a floor too big for `maxCells` cells of 100 m is refused with a
RangeError. `maxCells` is a whole number, 1 or more. The result's `cell`
says which. The questions:

1. Is the cell in the camera's picture? This is answered through the lens
   model, distortion included, within `range`.
2. Is the straight line from the camera to the cell clear?

It returns:

- the count of cameras that see each cell;
- each camera's footprint;
- for each zone, its open floor area, the share seen and the share seen by
  two or more cameras;
- the blind spots (connected unseen floor, largest first, at least
  `minBlindSpot` m²).

Cells inside equipment are not floor and are not counted. `height` asks about
a level above the floor instead, for example 1.5 m for a person's head.

What blocks the view:

- each aisle's racks, as one solid box per side, full height;
- conveyor and sorter beds, in 1 m pieces;
- station and workstation tables;
- palletizer frames;
- the file's walls and boxes.

**Why rays and not a depth render.** A depth render from each camera would
need a GPU and a page. Rays work the same in Node, in the MCP server, in a
worker and in tests. They give the same answer every time, and they can say
why a cell is hidden. A line of sight is walked through a coarse grid of the
occluders, so each ray tests only the boxes it passes. A few hundred thousand
rays take well under a second.

The cost is detail. Equipment is a set of boxes, not its drawn shape, so:

- a rack's open shelves count as solid (an assumption, and on the safe side:
  it may call a spot blind that a real camera sees between the shelves);
- loads, people and vehicles do not block the view;
- glTF models are not used.

`visibilityMatrix(file, sim)` asks the same of equipment: which cameras see
each lift, shuttle, vehicle, conveyor and station.

- A piece counts as seen when at least `minShare` of its sample points (20%
  by default, an assumption) are in a camera's picture with a clear line.
- `camerasSeeing(m, 'A1/lift/0')` answers "which cameras see lift L1".
- `everySeenBy(m, 2, 'lift')` answers "is every lift seen by two cameras",
  and lists the ones that are not.

Attached cameras are counted where their equipment is at the simulation's
current time.

## Assistants: the `camera_coverage` tool

The MCP server (`openflow3d-mcp`) has a `camera_coverage` tool. It takes:

- the scenario (`scenario` or `path`) and the cameras file (`cameras` or
  `camerasPath`);
- optionally `equipment` ("which cameras see it");
- `group` and `atLeast` ("is every lift seen by two");
- `cell`, `height` and `top`.

It returns:

- the method;
- per-zone coverage;
- the largest blind spots;
- the floor each camera sees;
- the answers to the questions asked;
- the provenance, including a hash of the cameras file.

Sensitive cameras are left out, and `sensitiveLeftOut` says how many. Only
the person who starts the server can include them, with
`OPENFLOW3D_MCP_SENSITIVE_CAMERAS=1`; no argument of the call can. See
[ai.md](ai.md).

For an assistant in the page, `CAMERA_COVERAGE_TOOL` is the same tool's name,
description and parameters as a JSON Schema. `cameraCoverageAnswer(args, {
scenario, cameras, includeSensitive })` answers a call. The page decides
`includeSensitive`; the assistant's arguments cannot.

## Every path takes the cameras file beside the scenario

| Where | How |
|---|---|
| A FlowView | `attachCameras(view, camerasFile, { scenario })` after the view is made from the scenario. |
| The layout editor | `attachCameraEditor(editor, container, { cameras: camerasFile, onChange })` on a mounted `mountLayoutEditor`. See "Editing" below. |
| Built pages | `openflow3d build site.json --cameras cameras.json -o site.html`. The page carries the cameras (sensitive ones left out unless `--include-sensitive-cameras`), uses the `scene-cameras.js` runtime, adds an "All cameras" button, and puts the layer on `window.cameras`. Not yet with `--cinema` or `--operations`. |
| USD | `camerasStageUsda(file, { sim })` writes the cameras as `Camera` prims, with focal length, apertures and the principal point as aperture offsets. `animatedCamerasUsda(file, timeline, { start, end, fps })` samples attached cameras over time. `exportUSDZWithCameras(scene, file)` adds them to three.js's USDZ export (that path has no aperture offsets: use the USDA text for an off-centre principal point). |
| Share sessions | Each viewer's page loads the same cameras file. When the presenter looks through a camera, the others follow to its place and direction (not its lens), unless it is sensitive (see above). |
| XR | `stepIntoCamera(xr, cams, id)` puts the viewer's eyes at a camera's place in VR, facing where it looks, with the comfort fade. |
| The MCP server | `camera_coverage` with `cameras` or `camerasPath`. |
| In-page assistant | `CAMERA_COVERAGE_TOOL` and `cameraCoverageAnswer`. |
| Studio | Not yet: the studio is not part of this release. It is to take the cameras file as the editor does. |

## Editing

On the layout editor's plan, `attachCameraEditor` draws each camera as a
dot with its view wedge and an aim handle:

- **Place camera** (with a kind chosen beside it) puts one where you click,
  4 m up (`height`), looking 6 m ahead.
- Drag the dot to move it, and the handle to aim it. Each drag is one undo
  step.
- From the keyboard: the arrow keys move a focused camera 0.1 m (1 m with
  Shift), `[` and `]` turn it 5°, and Delete removes it.
- **Export cameras** downloads the file, or passes it to `onExport`.
  Sensitive cameras are left out unless `includeSensitive`.

Attached cameras ride their equipment, so they are edited in the file.
`CameraEdits` is the same editing without a page: `place`, `move`, `aim`,
`point`, `set`, `remove`, `undo`, `redo`, `problems` and `export`.

## Live video

```ts
import { attachCameras, attachLiveVideo, whepSource, mjpegSource } from 'openflow3d/cameras';

const cams = attachCameras(view, camerasFile, { scenario });
const live = attachLiveVideo(cams, {
  sources: {
    'dock-north': whepSource({ url: 'https://gateway.example.test/dock-north/whep', token: () => host.videoToken() }),
    'pick-1': mjpegSource({ url: '/cameras/pick-1.mjpg' }),
  },
});
await cams.enter('dock-north');
live.setMode('blend');   // 'simulation' | 'live' | 'blend' | 'split'
live.setOpacity(0.5);
```

In the view of a camera with a source, the camera bar gets **Simulation |
Live | Blend | Split**, a slider (the video's opacity in Blend, where the
video ends in Split), **Check**, a **Live** or **Recording** badge and **Line
up**. The video is started when first chosen and stopped when you leave the
camera.

**Sources.** openflow3d plays video only through the browser's own players.
It never runs a video server and never passes video through anything of its
own. Every source has the same shape (`CameraSource`): a state (`connecting`,
`live`, `stalled`, `failed` or `ended`, with a message saying why), the
latest frame (a `<video>` element or an `ImageBitmap`), the frame's time, and
its wall-clock time.

| Source | For | Notes |
|---|---|---|
| `whepSource({ url, token? })` | WebRTC through WHEP: the lowest delay, best for live | A receive-only offer is POSTed as `application/sdp`; the token goes as `Authorization: Bearer …`; the answer is applied; the session is DELETEd on stop, also when the stop comes while the offer is still on its way (the session is DELETEd as soon as the gateway answers). ICE candidates are gathered before the offer is sent. |
| `hlsSource({ url })` | HLS and low-latency HLS | Only where the browser plays HLS itself. Elsewhere it fails and says so: give the camera your own player through `hostSource`. openflow3d adds no HLS library. |
| `mjpegSource({ url })` | MJPEG over HTTP: simple cameras | The multipart stream is parsed as it arrives, with caps (a picture's bytes, its headers, the picture size in pixels, at most `maxFps` pictures decoded a second). A malformed stream fails with what is wrong. |
| `fileSource({ url, start })` | A recording, with the wall-clock time it starts | It follows the twin: its time, speed and pause. |
| `hostSource({ video?, connect? })` | The host's own player | For a player that signs in to the site's video system, or HLS through a player the host already has. It plays into a `<video>` the host gives, or the host calls `push(frame, { width, height })`. |

**Tokens.** A cameras file's `stream` says where the picture comes from
(`whep:<url>`, `hls:<url>`, `mjpeg:<url>`, `file:<url>`, or an id the host
resolves; `parseStream` reads it). It never holds a password or token: the
validator refuses a stream with a user name, a password or a secret in its
address (`token=`, `key=`, `sig=`, signed-URL parameters such as `X-Amz-Signature=` and the like, in the query or after `#`). The host passes the token
when it makes the source (`token`, or `headers` for MJPEG), as a function so a
fresh one is asked for on each start. It is kept in the source's private
fields: it is never in the file, a log or a copy of the source.

**When the video stops.** If no new frame comes for `staleMs` (2 s by
default), the source says it has stalled. The switch has its own timer as
well: a frame older than its `staleMs` is never drawn as live, even if the
source has not noticed yet. Either way the view shows the simulation and a
banner says why ("Live video unavailable (no new frame for 2.1 s): showing
the simulation."). When frames come back, the chosen mode returns. A failed
or ended source stays on the simulation until Live is chosen again. A
recording paused because the twin is paused is not a stall: it is labelled
Recording, not Live.

**Video never leaves the page.**

- It is drawn into a canvas of its own over the view, never into the view's
  canvas, so captures, films and exports of the view never hold it. That
  canvas is marked `data-of3d-private="video"` for a host's own capture code.
- Share sessions send which camera is shown (or, for a sensitive camera,
  where you were before), never the stream, the token, the mode or a frame.
  Each viewer's own browser must be allowed to open the stream.
- Exports carry a camera's stream reference (credential-free), never video.
  Page bundles (`openflow3d build --cameras`) drop stream references
  (`camerasForExport(file, { includeStreams: false })`), and their runtime has
  no live video code.
- The `camera_coverage` tool (MCP and in-page) never repeats a stream.

**Most plant cameras speak RTSP, which browsers can't play.** Put a small
RTSP-to-WebRTC gateway on the site's network, next to the cameras. Several
open-source ones exist; any that offers WHEP (or HLS) will do. The gateway
pulls each camera's RTSP stream and offers it to browsers as WHEP; the
camera's `stream` is then `whep:` and the gateway's address for it. Keep the
gateway inside the site's network or behind its sign-in, and let it check the
token. openflow3d doesn't ship a gateway.

**People in the video.** Watching staff on video is regulated differently in
different countries, and the site owner decides what is allowed. Blurring
people is left to the host's player (`hostSource`) for now.

## Lining up

The simulated and the real picture line up when the camera file has the
camera's true lens and pose. Both can be measured.

**The lens** comes from the camera's data sheet (`fov`, or `fx`, `fy`, `cx`,
`cy` with `distortion`), or is measured once with a printed checkerboard:

```ts
import { applyAlignment, calibrateLens, checkerboardCorners } from 'openflow3d/cameras';

// For each picture of the board (from 3 or more angles): click its four outer inner corners.
const views = pictures.map((img) => checkerboardCorners(img, clicks.get(img)!, { cols: 9, rows: 6 }));
const cal = calibrateLens(views, { cols: 9, rows: 6, square: 0.025 }, { width: 1920, height: 1080 });
camerasFile = applyAlignment(camerasFile, 'dock-north', { lens: cal });
```

`checkerboardCorners` predicts the board's inner corners from the four clicks
and snaps each to the exact corner: a corner is a saddle point of the
brightness, where every nearby pixel's brightness gradient is at right angles
to the line to the corner; the corner is solved from that, again and again
until it moves less than 0.01 px (the method of OpenCV's cornerSubPix).
`calibrateLens` uses Zhang's method: a homography per picture, the focal
lengths and principal point in closed form, then Levenberg–Marquardt on the
intrinsics, the distortion (Brown–Conrady k1, k2, p1, p2 and optionally k3,
or fisheye k1 to k4) and every board pose together.

**Where the camera is.** Open **Line up** in the camera's view. Click a point
in the video that is easy to find in the model (a floor mark, a rack upright,
a column corner), then the same point in the model; repeat for four or more
points spread across the picture. **Solve** shows the reprojection error in
pixels, for all the points and for each one, so you know how well the
pictures match and which click is off. **Save** writes the pose into the
camera and calls `onAlign` with the new cameras file.

The same without the panel (this runs in Node; like all of `openflow3d/cameras`, it needs `three` installed):

```ts run
import { applyAlignment, lensOf, projectCamera, solveCameraPose, staticPose } from 'openflow3d/cameras';

// (validateCameras and CamerasFile are imported in the first example.)
const dock: CamerasFile = {
  cameras: 1,
  list: [{ id: 'dock-1', kind: 'tracking', position: [0, 6, -8], target: [0, 0, 4], lens: { fx: 900, fy: 900, width: 1280, height: 720, distortion: { model: 'brown', k1: -0.15, k2: 0.03 } } }],
};
const spec = dock.list[0]!;
const lens = lensOf(spec);
// The real camera hangs a little off its drawing (invented figures). Its picture shows four floor marks:
const real = { position: [0.2, 5.9, -7.8] as [number, number, number], pan: 91, tilt: -27.5, roll: 0.5 };
const marks: [number, number, number][] = [[-3, 0, 2], [3, 0, 2], [3, 0, 8], [-3, 0, 8]];
const points = marks.map((world) => {
  const p = projectCamera(real, lens, world)!; // in a page: where you clicked in the video
  return { image: [p.u, p.v] as [number, number], world };
});
const solved = solveCameraPose(points, lens, { start: staticPose(spec) });
console.log(`error ${solved.rms.toFixed(3)} px, camera at ${solved.pose.position.map((x) => x.toFixed(2)).join(', ')}`);
const next = applyAlignment(dock, 'dock-1', { pose: { ...solved, points }, delay: 0.35 });
if (validateCameras(next, null).length) throw new Error('the saved file should validate');
if (Math.abs(next.list[0]!.position![0] - 0.2) > 1e-3) throw new Error('the solved pose should be the real one');
```

The method (`solveCameraPose`): each clicked pixel is taken back through the
lens to a direction; the start is the camera's pose in its file, plus, with 6
or more points not on one plane, the direct linear transform, and with 4 or
more points on one plane (floor marks), the plane's homography. Each start is
refined by Gauss–Newton with Levenberg–Marquardt damping on the pixel error
through the full lens, and the best wins. An attached camera rides its
equipment, so only its lens and delay are saved.

**Distortion** is taken out of the video in a WebGL shader
(`UNDISTORT_FRAGMENT`), so it lies exactly over the simulated picture, which
is drawn as a pinhole: straight rack lines stay straight. Each overlay pixel
is a pinhole direction; the lens's distortion (Brown–Conrady or fisheye, as
in the cameras file) takes it to the video pixel to sample. Without WebGL the
same sum runs in TypeScript (`undistortMap`, `remapImage`) at up to 640
pixels across.

**Time.** Live video runs a fraction of a second behind the plant, and a
recording needs an offset. Each camera has a delay (`alignment.delay`,
seconds). `live.setDelay(0.3)` sets it; **sync on this event** works it out:
with the video on a moment that is easy to see in both pictures (a tote
passing a photo-eye), give the twin's time of the same moment:
`live.syncOnEvent(twinTime)`. `live.saveDelay()` writes it to the file. The
twin's time a frame shows is its wall-clock time, less the delay, counted
from the epoch (`epoch`: the wall-clock time at which the twin's time was 0;
by default worked out when the switch is attached, which is right for mirror
mode).

**Check mode** (**Check** in the bar, `live.setCheck(true)`) draws the
simulated equipment's outlines over the video: racks, conveyor beds, tables,
the file's walls and boxes, and the vehicles where the twin has them. A
camera that has been knocked, or a twin that has drifted, is obvious at once.

**In the cameras file**, a lined-up camera has its solved position, pan,
tilt, roll and lens, plus:

```json
"alignment": { "points": [{ "image": [412.3, 220.8], "world": [-2, 0, 0] }], "error": 0.42, "lens": "spec", "delay": 0.3, "at": "2026-12-21T10:00:00Z" }
```

**The demo "real camera"** in the example and the tests is the twin itself,
re-rendered through the camera's lens with its distortion, noise, a delay
and a mounting error of about 25 cm and a degree or so
(`examples/cameras/recording.ts`), so the tools have something honest to fix.
No video in the tests or examples comes from a real site.

### Checking with a real camera (manual, not yet done)

These steps have not been run: no real camera was available. One cheap IP
camera pointed at a few floor marks is enough.

1. Put an RTSP-to-WebRTC gateway with WHEP next to the camera, and check that
   its WHEP address plays in its own test page.
2. Give the camera a `stream` of `whep:` and that address, and a
   `whepSource` with the gateway's token, in the example page.
3. Live: the picture appears within a few seconds; unplug the camera's cable
   and check the banner appears and the view falls back to the simulation
   within `staleMs`; plug it back and check Live returns.
4. Lens: print a checkerboard, take 5 to 10 pictures at different angles,
   solve the lens, and check the error is under 0.5 px.
5. Pose: model the floor marks, Line up with 6 or more points, check the
   error is a few pixels at most, then turn on Check and see the outlines on
   the marks.
6. Time: wave a hand past something the twin also sees, sync on it, and check
   that the delay is sensible (0.1 to 1 s for WHEP).

## Assumptions

These figures are assumed, not measured; set your own where they matter.

| Figure | Default | Where |
|---|---|---|
| Lens | 60° vertical field of view, 1920 × 1080 | `lens` |
| Useful range | 30 m | `range` |
| Floor cell | 0.5 m | `cell` |
| Seen equipment | 20% of its sample points | `minShare` |
| Racks | solid, full height | coverage |
| New camera height in the editor | 4 m | `height` |
| Film width for USD | 36 mm (only the ratio to the focal length matters) | USD |
| No new frame before a stream counts as stalled | 2 s | `staleMs` (source and switch) |
| MJPEG caps | 8 MiB a picture, 8 KiB of headers, 3840 × 2160 pixels, 15 pictures a second | `maxPartBytes`, `maxHeaderBytes`, `maxPixels`, `maxFps` |
| WHEP wait for ICE, then for the answer | 3 s, then 10 s | `timeoutMs` |
| A vehicle's outline in check mode | 1.0 × 0.7 × 0.45 m | `VEHICLE_BOX` |
| Demo camera's lens, delay and mounting error | invented | `examples/cameras/recording.ts` |

## Example

[`examples/browser/cameras.html`](../examples/browser/cameras.html) shows an
invented site with cameras of each kind (`examples/cameras/site.ts`): two
security cameras, a PTZ tracking camera, a fixed one over the AMR loop, two
inspection cameras on the pick stations and one on an AMR. Click a camera to
look through it. **All cameras** opens the grid. **Coverage** tints the floor
and lists each zone's coverage, the largest blind spots (the aisles between
the racks), and whether every lift is seen by two cameras. **Camera with
video** flies into the AMR loop camera, whose stand-in "real camera" is the
twin re-rendered with distortion, noise, a delay and a mounting error and sent
as an MJPEG stream: choose Live, Blend or Split, turn on Check to see the
error, and Line up to fix it. **Stall the camera** stops its pictures, to show
the fallback.
