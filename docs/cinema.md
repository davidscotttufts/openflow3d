# Cinema: films of a simulation

`openflow3d/cinema` turns a running layout into a film: a scripted camera,
trucks that drive in and reverse onto a dock, a building that opens like a
dollhouse, people who carry and push, and a sky that follows the time of day.
Everything is a pure function of simulation time `t` (and a seed). You can
play it, seek either way, or capture it frame by frame with
`window.render(t)`: the same `t` always draws the same frame.

There are two ways to use it:

- **As data.** A cinema script is a JSON file beside a scenario.
  `openflow3d build scenario.json --cinema film.json -o film.html` makes one
  offline page with both.
- **As code.** Use the pieces on your own `FlowView` with `attachCinema`.

The module is experimental (v1.x): it may change in a minor release, with a
CHANGELOG note. See [how the API can grow](api.md#experimental). It is not
part of `openflow3d.js` or of other pages: only a page built with `--cinema`
carries it (`scene-cinema.js`, or `scene-operations-cinema.js` together with an
[operations file](operations.md)).

## Quick start

The demo is a small distribution centre, from the yard to the trailer. A truck
arrives and reverses onto a dock. Cartons are picked along a belt, palletized
by a robot and stretch wrapped. AGVs take the pallets to the dock, where a
forklift loads the trailer.

```sh
npx openflow3d build examples/cinema/distribution-centre.json \
  --cinema examples/cinema/distribution-centre-film.json \
  --assets examples/assets --budget 12000 -o film.html

# Play it: open film.html. Or render its cut to video (Playwright and ffmpeg):
node examples/capture/capture.mjs film.html film.mp4 --edit --fps 30 --width 1920 --height 1080 --gpu
```

`npm run demo` also writes `site/cinema.html`, the live version: play, seek,
jump to a shot, change the operation ("What if…": picking time, arrivals,
stations, AGVs), and take the camera or give it back.

## The script

```json
{
  "$schema": "../../schema/cinema-v1.json",
  "cinema": 1,
  "title": "Morning at the dock",
  "quality": "standard",
  "trucks": true,
  "building": { "x0": -33, "x1": 14, "z0": 0, "z1": 22, "height": 9, "openings": [{ "wall": "z1", "at": 3, "height": 4.2 }] },
  "cutaway": { "open": [[95, 0], [125, 1]] },
  "fadeWalls": true,
  "sky": { "hour": [[0, 7], [900, 10]], "seed": 7, "weather": { "cloud": 0.2 } },
  "camera": { "shots": [
    { "kind": "orbit", "start": 0, "end": 30, "around": [-9, 0, 18], "radius": 60, "height": 26, "from": 50, "to": 85, "title": "Morning" },
    { "kind": "follow", "start": 30, "end": 62, "target": "truck:out-1", "back": -21, "up": 6, "side": 9, "transition": { "blend": 5 } }
  ] }
}
```

| Field | What it does |
|---|---|
| `camera` | `{ "shots": [...] }`, or `{ "tour": [...] }`: points of interest the camera flies between. Without it, the viewer keeps the camera |
| `sky` | `hour`, `latitude`, `day`, `north`, `weather` (`cloud`, `rain`, `fog`, each 0 to 1; `lightning`), `seed`, `lamps` ([lamps at night](#lamps-at-night)) |
| `quality` | `draft`, `standard`, `final` or `phone` |
| `trucks` | `true`, or a list of dock ids: trucks that really drive to those doors |
| `wrappers` | Stations to draw as stretch wrappers |
| `building` | A shell: footprint, `height`, `storeys`, `openings`, colours. `"style": "warehouse"` dresses it: cladding, parapet, dock shelters, roof steel, lights, and a blank sign for a logo. `yardColor` lays asphalt outside it |
| `yard`, `interior`, `people`, `loaders` | [What fills the scene](#filling-the-scene) |
| `look` | [Light and lens](#light-and-lens) |
| `theme`, `models` | [Your brand and your models](#your-brand-and-your-models) |
| `xray` | How see-through the trailers are, 0 to 1 |
| `edit` | [The finished cut](#the-cut) |
| `cutaway` | Lifts the roof and upper storeys: `open` from 0 to 1 |
| `fadeWalls` | Fades the side of the building between the camera and its subject. `amount` sets when |
| `captions` | Each shot's `title` and `caption` on screen. They are left out of captured frames unless you set `"always"` |
| `speed` | The page's playback speed |

Values that change over time are a number, or `[time, value]` pairs. The
schema is [`schema/cinema-v1.json`](../schema/cinema-v1.json).
`validateCinema(script, { scenario })` checks more, such as the names in the
scenario, and gives the path to each problem:

```
camera.shots[1].target: no dock "out-9" in the scenario
```

The scenario format itself is unchanged. It is frozen for 1.0, so a film is a
file of its own, not a scenario field.

## Filling the scene

Nothing here is drawn unless the script asks for it.

```json
"building": { "x0": -34, "x1": 30, "z0": -8, "z1": 22, "height": 8, "style": "warehouse",
  "openings": [{ "wall": "z1", "at": 3, "kind": "dock", "label": "7" }, { "wall": "z1", "at": 8, "kind": "dock", "closed": true, "trailer": true }] },
"yard": true,
"interior": {
  "racks": [{ "x0": -30, "x1": -10, "z0": -6, "z1": 6, "along": "z", "levels": 4 }],
  "zones": [{ "kind": "walkway", "x0": -30, "x1": 20, "z0": 7, "z1": 8.4 }],
  "columns": [10, 10]
},
"people": [
  { "action": "walk", "path": [[-20, 8], [10, 8]], "loop": true },
  { "action": "work", "path": [[-4, 11]], "facing": 90 }
],
"loaders": ["out-1"]
```

- **`yard`** is at dock height (1.2 m below the floor): marked bays, a road,
  parked trailers, lights, a fence and trees.
- **`interior`** holds blocks of racking with stock, floor zones (`staging`,
  `hatch`, `walkway`), pallets on the floor (`stock`), guard `rails` and
  `columns`. No column stands on a `clear` point.
- **`people`** `walk`, `carry`, `push`, `stand`, `work` or `lift`. They follow
  `path` from `start`, at `speed`. They are scenery: the simulation doesn't
  know them.
- **`loaders`** give an outbound dock a forklift. It takes each pallet from
  where the simulation left it to its place in the trailer, one `forkRun` after
  another, and is done before the truck leaves. `loader:<dock>` is a camera
  target.

## Light and lens

`"look": true`, or a `preset` (`natural`, `golden`, `interior`, `crisp`) with
any of its numbers changed:

```json
"look": { "preset": "golden", "interior": [[130, 0], [130, 1], [640, 1], [640, 0]], "blur": 0.4 }
```

The scene is then lit by its own sky (an environment map made from it), with
ambient occlusion, glow, depth of field and grading. `interior` goes from
daylight (0) to a hall's lights (1); two pairs at one time change it on a cut.
The others are `exposure`, `contrast`, `saturation`, `warmth`, `bloom`,
`occlusion`, `vignette`, `blur` and `focus`. The `phone` preset keeps the
lighting and leaves out the rest.

## Your brand and your models

`theme` dresses the generic parts; `models` replaces them with your files.

```json
"theme": {
  "colors": { "accent": "#0057b8", "wall": "#eceff1", "cab": "#0057b8" },
  "logo": { "src": "logo.svg" },
  "surfaces": { "floor": { "map": "floor.webp", "tile": 4 }, "yard": { "texture": 0.5 } }
},
"models": {
  "tractor": { "src": "our-truck.glb", "rotateY": 180, "hitch": 5.9 },
  "forklift": { "src": "our-forklift.glb", "reach": 0.9, "forks": "mast" },
  "person": "people/",
  "node:wrapper": "our-wrapper.glb"
}
```

- Colours are `0xRRGGBB` numbers or `"#rrggbb"`; `DEFAULT_COLORS` lists them.
  Surfaces are `floor`, `wall`, `yard`, `apron` and `grass`. Their textures are
  made in the page, so they add no files.
- Model keys are `tractor`, `trailer`, `forklift`, `agv`, `person`, `pallet`,
  `case`, or any model slot of the view (`node:<id>`, `load:<kind>`). Without a
  file, the built-in shape stands in.
- `person` takes a file, a list of them, or a folder with openflow3d's own
  people files (`PEOPLE_FILES`).
- For a forklift, `reach` is how far forward the middle of its load is, and
  `forks` is what lifts: a part's name or, for a model in one piece, how many
  metres forward its forks begin.
- **Your files stay yours.** `openflow3d build` reads them from `--assets
  <folder>` (or beside the script) and puts them in the page. They never need
  to be in a public repository, but whoever has the page has the models.
- **Credits.** Each model's own credit line comes back as `credits`, and a
  built page shows them under "Model credits". CC BY models, such as
  `semi-truck.glb` and `forklift.glb`, need theirs shown with the film.

Models make a page large: the demo is about 9.4 MB, so it needs `--budget`.

## The cut

`edit` is the finished film: stretches of simulation time and how fast each
plays. A page plays it while the film has the camera; `capture.mjs --edit`
renders it.

```json
"edit": [{ "from": 46, "to": 55, "rate": 1.5 }, { "from": 163, "to": 171 }]
```

Keep each clip inside one shot, so a caption never runs over the next picture.
In code, `filmEdit(script.edit).simTime(s)` is the simulation time to draw `s`
seconds into the film. In a page it is `window.filmEdit`.

## Shots

Times are simulation seconds. Azimuths are degrees: 0 looks from +X, 90 from +Z.

| Kind | Moves |
|---|---|
| `keys` | Through keyframes, on smooth splines for both the camera and what it looks at |
| `orbit` | Round a point or a target, from one azimuth to another |
| `dolly` | In a straight line |
| `crane` | Up or down |
| `follow` | With a moving target: `back`, `up`, `side`, `ahead`. A negative `back` films it from the front; `azimuth` keeps the camera's own direction |
| `hold` | Not at all |

A shot starts with a cut, or with `"transition": { "blend": 3, "arc": 4 }`: a
3 second move from the last shot that rises 4 m on the way. A shot may be
shorter than its blend: the next blend goes on from where the camera is. `ease` is
`linear`, `smooth`, `in`, `out`, `in-out` or `hold`. `fov` zooms. A shot may also give a
focal length, sensor, f-stop, focus, shutter angle and roll: see "A physical camera" below.

**Targets** are a point, or the name of something that moves:
`truck:<dock>`, `loader:<dock>`, `vehicle:<fleet>/<i>`, `load:<id>`, `node:<id>` or `selected`.

A hand-held follow camera is usually damped frame by frame, so its picture
depends on the frames before it and it can't seek. Here a follow shot averages
the last `smooth` seconds of its target's path instead. A live simulation only
knows its present, so `applyCinemaScript` first runs the scenario once,
undrawn, and records where the targets go (`recordTargets`).

When the view runs the scenario with an operations file (`operationsTimeline`),
give `applyCinemaScript` the option `build` too, so these runs, and the
forklifts' plan (`loaders`), have the same booked trucks and shifts as the view:

```ts no-check
import { buildOperations, operationsTimeline } from 'openflow3d/operations';
const view = new FlowView({ container: document.body, source: operationsTimeline(scenario, operations) });
applyCinemaScript(view, script, { scenario, build: (sim, s) => buildOperations(sim, s, operations) });
```

`recordTargets(scenario, names, { build })` and `dockLoader(view, { scenario, build, … })`
take it the same way. Without it they run the scenario alone. A page made by
`openflow3d build --operations --cinema` does this itself.

## A physical camera

A shot may describe its camera the way a camera operator would. Every field is
optional. A shot with none of them is drawn exactly as before.

```json
{ "kind": "dolly", "start": 0, "end": 12, "from": [14, 1.6, 20], "to": [8, 1.6, 12], "target": "node:palletizer",
  "focalLength": 50, "sensor": "full-frame", "fStop": 2.8, "focus": "node:palletizer", "shutterAngle": 180, "roll": 0 }
```

| Field | Meaning |
|---|---|
| `focalLength` | Focal length in mm. With the sensor it sets the field of view |
| `sensor` | `full-frame` (36 × 24 mm, the default), `super35` (24.89 × 18.66), `aps-c` (23.6 × 15.7), `micro-four-thirds` (17.3 × 13), `1-inch` (13.2 × 8.8), or `[widthMm, heightMm]` |
| `fStop` | The f-stop. With `focalLength` it sets the depth of field. It needs `focalLength` |
| `focus` | What is sharp: a distance in metres, or a point or a named target to focus on. Default: what the shot looks at |
| `shutterAngle` | Degrees, 1 to 360. 180 is the film standard |
| `roll` | Degrees about the viewing direction. Positive turns the camera clockwise, seen from behind it |

`focalLength`, `fStop`, `focus` (as a distance), `shutterAngle` and `roll` are a
number or `[time, value]` pairs in simulation seconds, like `fov`. A focus pull
is `"focus": [[10, 4], [13, 12]]`. A zoom is `"focalLength": [[0, 35], [8, 85]]`.

**Field of view.** The vertical field of view is `2 × atan(h / 2f)`, with `f`
the focal length and `h` the height of the sensor in use. A picture wider than
the sensor uses its full width and less of its height, as a camera does when it
records 16:9 on a 3:2 sensor. A 50 mm lens on full frame sees 39.6° across and
27.0° up and down.

**`fov` and `focalLength` together.** The focal length wins and `fov` is not
used. That is not an error: `validateCinema` and `shotIssues` still return an
empty list, and the script is valid. `cinemaWarnings(script)` and
`shotWarnings(shots)` list it, with the path to the `fov`, and
`openflow3d build` prints it. A `sensor` without a `focalLength` is the other
warning: it does nothing.

**Depth of field.** With an `fStop`, the shot sets the depth of field itself,
in place of the look's `blur` and `focus`. The lens draws the blur of a thin
lens of that focal length and f-stop, focused at `focus`. It needs a `look`,
which is what turns the lens on. A shot with a `focus` but no `fStop` only moves
the focus; the look's `blur` still says how strong the blur is.

The lens has a limit. It draws no blur wider than 1.2 % of the picture's
height, in front of the focus or behind it. The far background of a thin lens
is blurred by more than that once the look's `blur` passes about 0.714, so from
there the background stays at 1.2 % and only the blur near the focus still
follows the lens. A lens shallower than `blur` 1 (85 mm at f/1.4 focused at
2 m, say) is drawn at 1.

**Shutter angle** says how long each frame is exposed: `exposureTime(180, 24)`
is 1/48 s. It is carried on the pose for a renderer that draws motion blur.
The built-in lens does not draw motion blur.

**Blends.** In a blend between two shots, numbers that both shots give move
from one to the other. The roll moves from or to level when only one shot has
it.

### The optics as functions

The formulas are in `src/cinema/physical.ts`, with no three.js. They are the
standard thin-lens ones. Focal lengths, sensor sizes and circles of confusion
are in mm; distances are in metres.

```ts run
import { CameraPath, blurCircle, circleOfConfusion, depthOfFieldLook, exposureTime, horizontalFov, hyperfocal, sharpLimits, verticalFov } from 'openflow3d/cinema';

const near = (a: number, b: number, tolerance: number) => {
  if (Math.abs(a - b) > tolerance) throw new Error(`expected about ${b}, got ${a}`);
};

// 50 mm on full frame: 39.6° across, 27.0° up and down.
near(horizontalFov(50, 'full-frame'), 39.6, 0.05);
near(verticalFov(50, 'full-frame'), 27.0, 0.05);
// A 16:9 picture uses the sensor's full width and 20.25 mm of its height.
near(verticalFov(50, 'full-frame', 16 / 9), 22.9, 0.05);

// Hyperfocal distance of 50 mm at f/8 with a 0.03 mm circle of confusion: f² / (N c) + f.
near(hyperfocal(50, 8, 0.03), 10.47, 0.005);
// Focused at 3 m, it is sharp from about 2.34 m to 4.19 m.
const { near: nearLimit, far } = sharpLimits(50, 8, 3, 0.03);
near(nearLimit, 2.34, 0.005);
near(far, 4.19, 0.005);
// At those limits the blur circle is the circle of confusion.
near(blurCircle(50, 8, 3, far), 0.03, 1e-9);
near(circleOfConfusion('full-frame'), 0.029, 0.0005);

// 180° at 24 frames a second exposes each frame for 1/48 s.
near(exposureTime(180, 24), 1 / 48, 1e-12);

// What the look's depth of field is set to for a lens.
const dof = depthOfFieldLook({ focalLength: 50, fStop: 2.8, focus: 4, sensorHeight: 24 });
if (!(dof.blur > 0 && dof.blur <= 1) || dof.focus !== 4) throw new Error('a blur from 0 to 1, focused at 4 m');

// A pose carries the derived field of view, the focus distance and the roll.
const path = new CameraPath([{ kind: 'hold', start: 0, end: 10, position: [0, 2, 10], target: [0, 2, 0], focalLength: 50, fStop: 2.8, focus: [0, 2, 4], roll: 5 }]);
const pose = path.at(5, { aspect: 16 / 9 });
near(pose.fov!, 22.9, 0.05);
near(pose.focus!, 6, 1e-9);
if (pose.roll !== 5 || pose.focalLength !== 50) throw new Error('the roll and the focal length are on the pose');
```

| Function | Gives |
|---|---|
| `verticalFov(f, sensor, aspect?)`, `horizontalFov(f, sensor, aspect?)` | The field of view in degrees |
| `angleOfView(f, size)`, `focalLengthFor(angle, size)` | The angle across `size` mm of sensor, and back |
| `sensorSize(sensor)`, `sensorArea(sensor, aspect?)` | The sensor, and the part of it a picture uses, in mm |
| `circleOfConfusion(sensor)` | The sensor's diagonal / 1500, in mm |
| `hyperfocal(f, N, c)` | The hyperfocal distance in metres: `f² / (N c) + f` |
| `sharpLimits(f, N, focus, c)` | The near and far limits of sharpness in metres |
| `blurCircle(f, N, focus, distance)` | The blur circle of a point, in mm on the sensor |
| `depthOfFieldLook({ focalLength, fStop, focus, sensorHeight })` | The look's `blur` and `focus` for that lens |
| `physicalLook(look, pose, distance, aspect?)` | A look with a pose's focus and depth of field put in |
| `exposureTime(shutterAngle, fps)` | Seconds each frame is exposed. The angle is 1 to 360, as a shot's is |
| `rollUp(position, target, roll)` | The camera's up direction for a roll |
| `cinemaWarnings(script)`, `shotWarnings(shots)` | What works but is probably not meant, with paths |

`CameraPath.at(t, { aspect })` takes the picture's width / height. Without it,
the sensor's own shape is used. If you draw poses yourself, set the camera's up
to `rollUp(pose.position, pose.target, pose.roll ?? 0)` before it looks at the
target.

## As code

```ts
import { scenarioTimeline } from 'openflow3d';
import type { ScenarioSpec } from 'openflow3d';
import { FlowView } from 'openflow3d/three';
import { applyCinemaScript, attachCinema, loadCinemaAssets, tour, type CinemaScript } from 'openflow3d/cinema';

declare const scenario: ScenarioSpec;
declare const script: CinemaScript;

// A whole script on a view…
const view = new FlowView({ container: document.body, source: scenarioTimeline(scenario), autoplay: false });
const assets = await loadCinemaAssets(script, { base: '/film/' }); // only if it names files
const film = applyCinemaScript(view, script, { scenario, assets });
console.log(film.credits); // show these with the film
film.cinema.installRenderHook({ duration: 900 }); // window.render(t), for capture

// …or only the parts you want.
const other = new FlowView({ container: document.body, source: scenarioTimeline(scenario) });
const cinema = attachCinema(other, {
  camera: tour([{ at: 'node:pick-1', title: 'Picking' }, { at: [3, 1, 28], title: 'The dock', distance: 18 }]),
  sky: { hour: 17, weather: { rain: 0.6 }, seed: 3 },
});
cinema.add((t) => {
  // Draw anything else from t here. Don't add up frame times: then it can't seek.
});
```

`cinema.renderAt(t)` draws an exact time, also between simulation steps.
`cinema.directing = false` gives the camera to the viewer; so does dragging or
scrolling (`onYield` tells you). `dispose()` puts the view back; after
`view.dispose()` it only frees what the film made.

### Vehicles

`planDocking` plans an arrival once: along the yard, past the door, then
reversing on, with the trailer following its tractor within its steering
limits. `vehiclePoseAt(plan, t)` reads it.

```ts run
import { planDocking, vehiclePoseAt } from 'openflow3d/cinema';

const plan = planDocking({ dock: { x: 0, z: 0, h: Math.PI }, duration: 60, straight: 30 });
const end = vehiclePoseAt(plan, 60);
console.log(Math.hypot(end.x, end.z) < 0.05, end.gear); // => true -1
```

- `planLeg` and `planDeparture` do the same for other legs; `RoadGraph` finds
  the shortest way over roads you define.
- `forkRun` is one pallet's trip into a trailer by forklift or AGV: forks in,
  lift, back out, turn, drive in, set down.
- `makeTruck` draws a tractor and trailer or a box truck with see-through
  walls, rear and side doors and a lift gate. `dockTrucks` puts them at a
  scenario's docks, with each trailer's real loads inside.

Headings `h` turn as three.js `rotation.y` does: forward is
`(cos h, 0, −sin h)`.

### People

`makePerson` walks a figure along a path while it carries a box or pushes a
trolley; `lifter` lifts a box again and again. The walk clip is posed at `t`,
then inverse kinematics (`Rig`) puts the hands on the load. They work with the
figures in `examples/assets` and any rig with the same bone names. `makeCrowd`
makes a script's `people`.

### Cutaway, sky and quality

`Dollhouse` and `WallFader` also work on your own building model: give them
its parts. `CinemaSky` moves the lights that FlowView's lighting preset made.
Rain falls as streaks round the camera: dark, bluish grey against a
daylight sky (a shade of the air's own colour, `skyAt(...).rainColor`), pale
at night.

#### Lamps at night

A plant with no building round it is dark at night. `"sky": { "lamps": true }`
puts pole lamps round it, lit from just before sunset to just after sunrise:

```json
"sky": { "hour": [[0, 18], [600, 23]], "lamps": { "spacing": 20, "height": 8, "lights": 6 } }
```

| Field | What it does |
|---|---|
| `at` | Where the poles stand, `[x, z]` each. Default: round what the view draws, `margin` outside it |
| `spacing`, `margin` | Metres between poles round the plant (default 24), and how far outside it (default 4) |
| `height` | Pole height, m. Default 8 |
| `color` | Lamp colour, `0xRRGGBB`. Default `0xffd2a0` |
| `lights` | How many lamps cast real light, at most (default 6, up to 32), spread along the row. Every lamp has a glowing head and a pool of light on the ground |

Poles, heads and pools are three draw calls however many lamps there are (at
most 400 round the bounds). By day the lamps stand unlit, and their lights
are off. `CinemaSky` takes the outline as `bounds` in its options;
`attachCinema` passes the view's. `lampPoints(lamps, bounds)` gives the poles'
places.

| Preset | Pixels | Shadows | For |
|---|---|---|---|
| `draft` | 1× | 1K | Scrubbing |
| `standard` | The screen's, up to 2× | 2K | Live viewing |
| `final` | 2× supersampled, up to 4× | 8K (or the GPU's limit) | Video |
| `phone` | 1× | None | Phones |

`pickQuality()` chooses one for the device, or takes `?quality=` from the
page's address. FlowView's own `autoQuality` still works next to it: it lowers
the resolution when a live view can't keep up.

## Accessibility

- With reduced motion (the system setting, or `?still`), each shot is a still
  and shots cut. Rain stands still.
- Captions are in a status region, so a screen reader reads each shot's title
  and caption once.
- A built page has a Camera control, Film or Free, usable from the keyboard.

## Limits

- Frames are the same for one version on one GPU and browser. Between GPUs,
  edges can differ by a shade.
- A view fed by hand-written code has no scenario to record, so follow shots
  there lock rigidly to their target. Pass your own `resolve(name, t)` to
  smooth them.
- The building, yard and hall are generic scenery. For a real site, use your own models.
- A forklift has no driver: call it automated, or use a model with one.
- A `theme` doesn't repaint a model file.
- Distances, speeds and timings are generic, not measured from any site.
