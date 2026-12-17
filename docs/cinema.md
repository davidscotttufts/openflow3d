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
| `sky` | `hour`, `latitude`, `day`, `north`, `weather` (`cloud`, `rain`, `fog`, each 0 to 1; `lightning`), `seed` |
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
`linear`, `smooth`, `in`, `out`, `in-out` or `hold`. `fov` zooms.

**Targets** are a point, or the name of something that moves:
`truck:<dock>`, `loader:<dock>`, `vehicle:<fleet>/<i>`, `load:<id>`, `node:<id>` or `selected`.

A hand-held follow camera is usually damped frame by frame, so its picture
depends on the frames before it and it can't seek. Here a follow shot averages
the last `smooth` seconds of its target's path instead. A live simulation only
knows its present, so `applyCinemaScript` first runs the scenario once,
undrawn, and records where the targets go (`recordTargets`).

## As code

```ts
import { assembledTimeline } from 'openflow3d';
import type { ScenarioSpec } from 'openflow3d';
import { FlowView } from 'openflow3d/three';
import { applyCinemaScript, attachCinema, loadCinemaAssets, tour, type CinemaScript } from 'openflow3d/cinema';

declare const scenario: ScenarioSpec;
declare const script: CinemaScript;

// A whole script on a view…
const view = new FlowView({ container: document.body, source: assembledTimeline(scenario), autoplay: false });
const assets = await loadCinemaAssets(script, { base: '/film/' }); // only if it names files
const film = applyCinemaScript(view, script, { scenario, assets });
console.log(film.credits); // show these with the film
film.cinema.installRenderHook({ duration: 900 }); // window.render(t), for capture

// …or only the parts you want.
const other = new FlowView({ container: document.body, source: assembledTimeline(scenario) });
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
