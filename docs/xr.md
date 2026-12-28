# VR and AR walkthroughs

`openflow3d/xr` takes a `FlowView` into WebXR. In a VR headset you stand in
the site at eye height, teleport about, point at totes and machines to see
what they are, and ride along with a load or a forklift. In AR (a phone or a
headset that sees the room) the site stands on a real table as a model you
walk round.

It is a separate entry point, loaded only when a page asks for it: nothing of
it is in `openflow3d.js` or the page scripts. **Experimental (v1.x).**

> It has been tested against a fake WebXR device and three.js's own WebXR
> code (see "Testing without a headset" below), not yet on a real headset.

## Entering VR

Browsers start a VR session only from a person's action, so call `enterXR`
from a button. Load the module when the button is pressed (or when the page is
idle), so pages without XR don't pay for it:

```ts
import { Simulation } from 'openflow3d';
import { FlowView } from 'openflow3d/three';

const sim = new Simulation({ seed: 1 });
// ... build the site ...
const view = new FlowView({ container: document.getElementById('view')!, source: sim });

const button = document.getElementById('enter-vr') as HTMLButtonElement;
const { xrSupport } = await import('openflow3d/xr');
const support = await xrSupport();
button.disabled = !support.vr;
button.title = support.reason ?? '';

button.onclick = async () => {
  const { enterXR } = await import('openflow3d/xr');
  try {
    const xr = await enterXR(view);   // { mode: 'ar' } for the table in AR
    await xr.ended;                   // the session is over, the view is as it was
  } catch (e) {
    // "This browser has no WebXR ...", "... can't start an immersive VR session", ...
    alert((e as Error).message);
  }
};
```

`xrSupport` never throws or rejects: it says whether VR and AR can start, and
why not in plain words when neither can (also when the `xr` given is not a
WebXR system). In Node, or a browser without WebXR, it says so:

```ts run
import { xrSupport, defaultXRStrings } from 'openflow3d/xr';

const support = await xrSupport();
console.log(support.vr, support.ar);            // false false (no WebXR here)
console.log(support.reason === defaultXRStrings.noXR); // true
console.log(support.code);                      // no-webxr
```

`code` says the same as `reason` for a page to branch on or translate: `no-webxr`
(no `navigator.xr`), `insecure` (not https or localhost), `no-device` (WebXR, but
neither session) or `bad-xr` (the `xr` given is not a WebXR system); null when VR
or AR can start. `reason` is in English unless you pass the `XRStrings` you
translate, as for `enterXR`:

```ts run
const translated = await xrSupport(undefined, { strings: { noXR: 'Kein WebXR in diesem Browser' } });
console.log(translated.reason, translated.code); // Kein WebXR in diesem Browser no-webxr
```

`enterXR` rejects, with the same words, when:

- there is no `navigator.xr` (or the page is not on https or localhost, where browsers turn WebXR off);
- the device can't start that kind of session;
- the view is already in a session, or one is still starting (a second press of the button);
- the view draws with three's WebGPU renderer (`createFlowView` with WebGPU). three.js's WebXR needs the WebGL renderer: make the view with `new FlowView(...)` or `createFlowView({ backend: 'webgl' })`.

The view's live region announces the reason too, so a screen reader hears it.

See `examples/browser/xr.html` for a page with "Enter VR" and "AR on a table"
buttons that falls back to a message.

## In VR

| Do this | To |
|---|---|
| Point at the floor, pull the trigger | Teleport there (the reticle is green where you can stand, red where equipment is in the way) |
| Push a thumbstick left or right | Snap turn 30° |
| Point at a tote, a person, a vehicle or a machine, pull the trigger | Select it, as a mouse click does; its description shows in a panel in front of you |
| Point at nothing, pull the trigger | Clear the selection |
| Squeeze the grip | Show or hide the menu |
| Hand tracking | The same, with a pinch for the trigger; the menu has turn buttons for hands with no thumbstick |

The menu has Play or Pause, Slower and Faster (the view's `+` and `−` steps),
Turn left and Turn right, Tabletop or Life size, Ride along or Stop riding,
and Exit.

You stand on the floor at your own height (the device's floor-level space).
On a device without one, the floor is put at the walk view's eye height below
your head (`walk.eyeHeight`, 1.6 m by default). You start where the 3D view
was looking, facing the way it looked.

### Comfort and reduced motion

- You move by teleporting and snap turning: the view never glides or turns
  smoothly unless you ask for it.
- A teleport fades to black and back (`fade`, 0.2 s each way), so the jump is
  not seen.
- `smoothMove: true` adds walking with the left thumbstick (1.4 m/s). It is
  ignored, with a warning, when the view asks for reduced motion.
- Riding along jumps after the rider every `ride.stepDistance` metres (3 by
  default) with the fade, and keeps you facing where you face. `ride.motion:
  'smooth'` follows every frame; `ride.turns: true` turns you with the rider.
- Under reduced motion (`FlowView`'s `reducedMotion`, from the person's
  `prefers-reduced-motion` setting) the fade is a plain cut, riding is always
  in steps and never turns you, and smooth movement is off.

### Riding along

Select a load, a person or a vehicle (point and pull the trigger, or from the
page with `view.select` or `view.selectRider`), then press Ride along. With a
person or a vehicle your head is at its eyes (its body is hidden from you);
with a load you stand 1.5 m behind it, at least 1.2 m up. Riding stops when
the load leaves the system, when something else is selected, or when you
teleport; your feet go back to the floor where you are.

### Tabletop in VR

Tabletop shrinks the site to a model about `tableSize` metres across (1.2 m by
default) on a table in front of you, a little below your eyes. Walk round it
and point at things on it as at life size. The site's own floor gives way to a
plate the size of the layout. Life size takes you back to where you stood.
Start in it with `scale: 'table'`.

## AR on a table

`enterXR(view, { mode: 'ar' })` starts an `immersive-ar` session. The site
stands on a table 0.8 m across (`tableSize`), first in front of you. Where the
device can find surfaces (hit testing), a ring shows where you look (the
centre of the screen on a phone) meets a real table or the floor: look there
and pull the trigger (or tap the screen) to move the site there. The ring
follows your gaze, not a controller's ray. Without hit testing it goes in
front of you again. On a device with no floor-level space, the table starts
0.55 m below your eyes.
The scene's background is left out so the room shows through.

## The simulation's clock

XR frames keep the simulation's own clock, by the rule the view's frame loop
uses: real time (at most 0.1 s of it a frame) times `view.speed` is added each
frame, the simulation catches up by at most `maxStepsPerFrame` steps, and a
backlog it can't catch up is dropped. Each XR frame shows the simulation at
its time exactly as `view.renderAt(time)` would (a test compares the two).

While the session runs, the view's own loop waits: `xr.playing`, `xr.play()`
and `xr.pause()` (and the menu) play and pause in XR. `view.play()` from the
page plays in XR too. `view.speed` is shared. `seek`, `select` and the rest of
the view's methods work as usual; what they draw shows at the next XR frame.

## Leaving

`exitXR(view)`, `xr.exit()`, the menu's Exit, or taking the headset off end
the session. The view then has its camera, its plan camera, the walker, the
camera view (orbit, plan, ride or walk), the canvas size, its render step
(`renderWith`) and its own render loop back exactly as before; it plays if the
simulation was playing in XR. Disposing the view during a session ends the
session first.

## Options

| Option | Default | What it does |
|---|---|---|
| `mode` | `'vr'` | `'vr'` or `'ar'` |
| `scale` | `'life'` (VR), `'table'` (AR) | Start at life size or on a table |
| `tableSize` | 1.2 (VR), 0.8 (AR) | Width of the table model, metres (0.2 to 10) |
| `snapAngle` | 30 | Degrees per snap turn (5 to 180) |
| `fade` | 0.2, or 0 under reduced motion | Seconds of the comfort fade each way (0 to 2) |
| `smoothMove` | false | Walk with the left thumbstick too |
| `ride` | `{ motion: 'steps', stepDistance: 3, turns: false }` | How riding along moves you |
| `menu` | true | Show the menu when the session starts |
| `strings` | English | Translated text (`XRStrings`; see `defaultXRStrings`) |
| `xr` | `navigator.xr` | The WebXR system, e.g. a polyfill or the WebXR emulator |

The table sizes, the step distance, the 1.5 m behind a load and the 1.4 m/s
walking pace are assumptions chosen to be comfortable, not measured figures.

The returned `FlowXR` has the same controls as the menu for a page or a test:
`play()`, `pause()`, `speed`, `turn(-1 | 1)`, `teleport({ x, z })`,
`setScale('life' | 'table')`, `ride(true | false)`, `showMenu(open)`,
`press(action)` (false when that button does nothing now, or is not on the
menu now, such as Play while playing; an unknown action throws), `exit()`;
and what is shown: `menuText`, `inspectorText`,
`rig` (where your tracked space is in the site), `placement` (the table).

## Testing without a headset

The session logic (teleport, snap turn, the table, the comfort fade, the
clock, ray picking maths, the menu) is plain TypeScript in `src/xr/logic.ts`,
tested in Node (`test/xr-logic.test.ts`). The WebXR wiring is tested against a
small fake `navigator.xr`, `XRSession`, reference spaces and controllers
(`test/helpers/fake-xr.ts`), with three.js's real `WebXRManager` on a stub
renderer and a real `FlowView` (`test/xr.test.ts`). To try a page on a
desktop, the WebXR emulator browser extensions (or the browser's own XR
device emulation) stand in for a headset.

## Limits

- Not yet tried on a real headset or phone.
- No standalone script: use the npm package (`openflow3d/xr`) with a bundler
  or an import map. A `<script>` version would need `openflow3d.js` to share
  more of three.js than it has room for.
- Teleporting goes to the floor (height 0), not onto decks or mezzanines.
- Hand tracking uses the hand's pointing ray and pinch; hands are not drawn.
- WebGPU views are refused (three.js's WebXR needs WebGL).
