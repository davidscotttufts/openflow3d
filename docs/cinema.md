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
carries it (`scene-cinema.js`).

## Quick start

The demo is a small distribution centre. A truck arrives and reverses onto a
dock. Cartons are picked along a belt, palletized and stretch wrapped. An AGV
takes the pallets into the trailer.

```sh
npx openflow3d build examples/cinema/distribution-centre.json \
  --cinema examples/cinema/distribution-centre-film.json \
  --models examples/cinema/models.json -o film.html

# Play it: open film.html. Or render it to video (Playwright and ffmpeg):
node examples/capture/capture.mjs film.html film.mp4 --to 375 --speed 6 --fps 30 --width 1920 --height 1080 --gpu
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
  "sky": { "hour": [[0, 7], [375, 10]], "seed": 7, "weather": { "cloud": 0.2 } },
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
| `building` | A plain shell: footprint, `height`, `storeys`, `openings`, colours. `yardColor` lays asphalt outside it |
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
3 second move from the last shot that rises 4 m on the way. `ease` is
`linear`, `smooth`, `in`, `out`, `in-out` or `hold`. `fov` zooms.

**Targets** are a point, or the name of something that moves:
`truck:<dock>`, `vehicle:<fleet>/<i>`, `load:<id>`, `node:<id>` or `selected`.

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
import { applyCinemaScript, attachCinema, tour, type CinemaScript } from 'openflow3d/cinema';

declare const scenario: ScenarioSpec;
declare const script: CinemaScript;

// A whole script on a view…
const view = new FlowView({ container: document.body, source: assembledTimeline(scenario), autoplay: false });
const film = applyCinemaScript(view, script, { scenario });
film.cinema.installRenderHook({ duration: 375 }); // window.render(t), for capture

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
scrolling (`onYield` tells you). `dispose()` puts the view back.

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
figures in `examples/assets` and any rig with the same bone names. These are
code only: a script can't place people yet.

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
- The building is a plain shell. For a real one, use your own model.
- Distances, speeds and timings are generic, not measured from any site.
