# Layout editor

**Experimental (v1.x):** may change in a minor release, with a CHANGELOG note.

Build or change a scenario's layout by hand, in the browser: place equipment from a palette, draw conveyor tracks on a grid, join them by dragging one end onto another, set properties with live checks, and press Run to see the edited layout working in the same place. What you get is an ordinary scenario JSON file that validates; nothing new is added to the scenario format.

To start from a CAD drawing instead, import it first ([import.md](import.md)) and then open the result in the editor.

There are three entry points:

| Entry point | What it holds |
|---|---|
| `openflow3d/editor` | The editor's model: the scenario being edited, edits as data, undo and redo, snapping, connections, problems tied to items, and export. Plain TypeScript with no DOM and no three.js, so it also runs in Node |
| `openflow3d/editor/three` | `mountLayoutEditor`: the editor in a page, drawn over a `FlowView` in plan view |
| `openflow3d/editor/react` | `<LayoutEditor>`, the same as a React component (React 18 and 19) |

For pages without a bundler, `dist/standalone/openflow3d-editor.js` holds the editor alone. Load it after `openflow3d.js`, when it is needed: it uses that script's library and three.js, so `openflow3d.js` does not grow.

## In a page

```ts
import { mountLayoutEditor } from 'openflow3d/editor/three';

const editor = mountLayoutEditor(document.getElementById('editor')!, {
  scenario: await (await fetch('plant.json')).json(), // or leave out for a small starting line
  grid: 0.5, // metres; the toolbar can change it
  onChange: (scenario) => localStorage.setItem('draft', JSON.stringify(scenario)),
});
// editor.model is the LayoutModel below; editor.run() and editor.edit() switch modes.
```

Without a bundler:

```html
<script src="openflow3d.js"></script>
<script src="openflow3d-editor.js"></script>
<script>
  OpenFlow3DEditor.mountLayoutEditor(document.getElementById('editor'), { scenario });
</script>
```

In React:

<!-- ts-prelude
import type { ScenarioSpec } from 'openflow3d';
declare const scenario: ScenarioSpec;
declare function setDraft(draft: ScenarioSpec): void;
-->

```tsx
import { LayoutEditor } from 'openflow3d/editor/react';

<LayoutEditor scenario={scenario} onChange={setDraft} style={{ height: '80vh' }} />;
```

A different `scenario` (or `model`) prop starts the editor again with an empty history. To follow the edits, use `onChange`.

The [example page](../editor.html) is the editor on one offline page (`examples/browser/editor.html`; `npm run demo` builds it).

## What it shows

- A toolbar: Select or Draw track, Undo and Redo, Duplicate, Turn, Delete, the grid size and snapping, the view controls (Zoom out, Zoom in, Fit and 3D look; see [View controls](#view-controls)), Open scenario, Export JSON, and Run.
- A palette with every kind of node the scenario format has: track, source, sink, station, storage aisle, workstation, sorter, palletizer, depalletizer, dock, fleet and crew.
- The plan: the 3D view seen from straight above (an orthographic camera), with the grid and each item drawn over it. Items with errors are outlined in red, items with warnings in amber. A diamond marks a divert (a track with more than one exit), a square a merge (more than one thing leads into it). Dashed lines show links that the layout does not show by touching, such as a station's output.
- An item list (every node; Tab to it and press Enter to select one), a properties panel for the selected item, and the problems.

The 3D view under the plan is rebuilt a moment after each change (`settle`, default 250 ms), when the scenario builds. Until then the plan already shows the change.

## Editing with the mouse

- **Place:** drag an item from the palette onto the plan, or click it to place it in the middle of the view. A **source** dropped on the start of a track feeds it. A **sink** or **station** dropped on the end of a track becomes its exit, half a metre past the end and facing along it; a station dropped on a track's start feeds that track.
- **Move:** drag an item. It moves in grid steps.
- **Draw a track:** choose Draw track, click where it starts, then click each point it runs to. Hold Shift for an arc that leaves the way the track is going (arcs turn in whole 15° steps). Double-click or press Enter to finish, Escape to stop. A track started on the end of another track (or on a station's out side) continues it and is joined to it. A track finished on another's start (or on a station's or sink's in side) leads into it.
- **Join tracks:** drag the end of a track (the filled dot) onto the start of another (the hollow dot). The end snaps onto it within `snapRadius` (default 0.6 m) and the first track then leads into the second. Dragging a start onto another track's end joins them the other way. Only where the end is let go counts: passing over a port on the way joins nothing. The rest of the track stays where it is (a moved start bends the first run so the track still meets its next part facing the same way). Two exits make a divert; two tracks into one make a merge.
- **Pan and zoom:** drag the empty floor (or use the middle button, or Alt+drag) to pan; the mouse wheel zooms about the pointer. A click on empty floor clears the selection.

## Editing with the keyboard

Everything except drawing a free-form track works without a mouse. The plan (the "Layout plan" area) takes focus with Tab, and these keys work anywhere in the editor except in a text field:

| Key | Action |
|---|---|
| Arrow keys | Move the selection one grid step (Shift: ten). With nothing selected: pan |
| R / Shift+R | Turn the selection 15° / 90° |
| Delete or Backspace | Delete the selection |
| Ctrl or Cmd+D | Duplicate the selection |
| Ctrl or Cmd+Z | Undo |
| Shift+Ctrl or Cmd+Z, Ctrl+Y | Redo |
| Escape | Stop drawing, or clear the selection |
| Enter | Finish the track being drawn |
| + / − | Zoom in or out |
| F | Fit: show the whole layout |
| V | 3D look on or off (Escape also ends it) |

With the keyboard, a palette button places its item in the middle of the view (the Track button places a straight 5 m track; a Source needs a track selected, which it then feeds). The track's ends, its exits and every other field are then in the properties panel. Actions are announced through a live region ("station-1 at x 6, z 2", "track-1 leads into track-2"). The buttons, fields and lists follow the rest of the UI ([accessibility.md](accessibility.md)): every control has a name, toggles use `aria-pressed`, the selected item in the list has `aria-current`, a field with an error has `aria-invalid` and is described by the message. `test/editor-dom.test.tsx` runs axe-core over the editor.

## View controls

While editing, the toolbar has:

| Button | Key | What it does |
|---|---|---|
| Zoom out (−) | − | Zoom out about the middle of the plan |
| Zoom in (+) | + | Zoom in about the middle of the plan |
| Fit | F | Show the whole layout |
| 3D look | V | Show the layout in an orbit 3D view: drag to turn it, scroll to zoom. The plan drawing is put away and editing waits (the tools are disabled, the palette and side panel cannot be used) until 3D look is pressed again, or V or Escape. Then the plan comes back as it was |

3D look uses the 3D view under the plan, so it needs `preview` (the default) and a layout that builds; otherwise the button is disabled. Each button has a name and a tooltip with its key, and Tab reaches them in the toolbar.

A host app turns the 3D look on or off with `editor.look(true)` / `editor.look(false)` (the same as V, and only while editing with a preview), reads `editor.looking`, and hears every change, also when the editor ends the look itself (Run, a rebuild), through the `onLook(on)` option.

When running, the toolbar has the controls of the view instead:

| Control | Key (with the 3D view focused) | What it does |
|---|---|---|
| Play / Pause | Space or K | Play or pause the run |
| Speed | + / − | 1× to 500× simulated seconds per second |
| Time | | The simulation clock, hh:mm:ss |
| Restart | | Start the run again from time 0, keeping the view and the speed |
| Plan, 3D, Walk | 2, 1, 4 | Top-down plan, a free orbit view, or walk the floor at eye height (arrows or W, A, S, D; the 3D view takes focus) |

The run plays the edited scenario as a live simulation, which only goes forward, so there is no seek bar: Restart builds the run again from the start. The view's other keys (comma and full stop step ten seconds forward or back, N and P select loads, 3 rides a selected load) work as in any `FlowView`. The run starts playing unless the reader asks for reduced motion (`prefers-reduced-motion`, or `viewOptions.reducedMotion`), in which case it starts paused and Play starts it. All the text of these controls is in `EditorStrings` (`zoomIn`, `zoomOut`, `look`, `looking`, `play`, `pause`, `speed`, `time`, `restart`, `viewGroup`, `viewPlan`, `view3D`, `viewWalk`).

## Properties and problems

The properties panel is made from the scenario JSON Schema (`scenarioJsonSchema`): one field per property of the item's type, with the schema's description, limits and choices. Numbers are number fields, choices are lists, references to other nodes (`output`, `crew`, …) are lists of the ids they may name, points are x, y and z, a track's `exits` are a list you can add to and remove from, and anything else (distributions, loads, lists) is JSON text. Changing `id` renames the node everywhere it is named: exits, outputs, load destinations, sorter chutes, fleet drop-offs, order release lists, failures and KPIs.

Problems update as you edit. Each is tied to its item and, where there is one, the field: the field is marked and described by the message, and the problem's button in the list selects the item and moves to the field. They come from three places:

1. the validator (`validateScenario`), as you type;
2. building the scenario (problems only building shows, such as too many sorter carriers for the loop), a moment after each change;
3. layout warnings: a track that ends where another starts but does not lead into it, a track that leads nowhere, a track nothing leads into. Warnings do not stop Run.

## Run

Run builds the edited scenario and plays it in the same place, starting in the same plan view. The palette and panels hide, and the toolbar shows the run controls ([View controls](#view-controls)): play and pause, speed, the clock, Restart, and Plan, 3D or Walk. Back to editing returns. Run refuses while there are errors, says how many, and moves to the problems.

## In a host app

An app that has its own toolbar and panels can mount the plan alone and drive it through the handle and `editor.model`:

```ts
import { mountLayoutEditor } from 'openflow3d/editor/three';
import { FlowView } from 'openflow3d/three';

const editor = mountLayoutEditor(document.getElementById('editor')!, {
  parts: { toolbar: false, palette: false, side: false }, // each defaults to true
  theme: 'dark', // or 'light' (default); the 3D view's colours are viewOptions.theme
  // Your own view factory can still draw on the editor's one renderer (one WebGL context for every view).
  createView: (options) => new FlowView(options),
  shareRenderer: true, // options.renderer is the editor's one renderer
});

editor.model.place('station', [4, 2]); // edits go through the model; the plan redraws
if (editor.run()) {
  const view = editor.view as FlowView; // a FlowView while running (createView above makes one)
  view.speed = 10;
  view.pause();
  view.setView('orbit');
  editor.restart(); // from time 0 again, same speed and view
}
editor.edit();
editor.dispose(); // also releases the editor's renderer
```

**Parts.** `parts` leaves out the toolbar (`toolbar: false`), the palette (`palette: false`) or the side panel with items, properties and problems (`side: false`). The plan fills the room they leave. Everything they do is on the handle (`setTool`, `run`, `edit`, `restart`, `fit`) and the model (`place`, `undo`, `redo`, `select`, `setField`, `issues`, `fields`, `exportScenario`).

**Run controls.** While running, `editor.view` is the `FlowView` (unless your `createView` returns something else): `play()`, `pause()`, `playing`, `speed`, `time`, `seek(t)` (forward only: a run is a live simulation) and `setView('plan' | 'orbit' | 'walk')`, with `on('frame', …)` to follow it. `editor.restart()` starts the run again from time 0, keeping the speed and the view, and returns false when not running. `editor.view` changes on every `run()`, `restart()` and rebuild of the preview, so read it each time rather than keeping it. Anything you add to a view (cameras, overlays) goes with it: the `onViewDispose(view)` option is called with each view just before the editor frees it, while it still works, so you can take your overlays off and put them on the next one (`createView` tells you of that).

**One renderer.** The editor makes one `WebGLRenderer` and draws every view on it. With your own `createView`, `options` has no renderer unless you set `shareRenderer: true`: then `options.renderer` is the editor's, so your views share its one WebGL context too, however often the layout is rebuilt. `dispose()` disposes it and gives its WebGL context back.

**Colours.** The plan and the panels take their colours from CSS custom properties, which you can set on the container (or on `.of3d-ed` to change the dark preset):

| Property | Light default | What it colours |
|---|---|---|
| `--of3d-ed-text` | `#1d2733` | Panel text |
| `--of3d-ed-bg` | `#f4f6f8` | Behind the panels |
| `--of3d-ed-panel` | `#fff` | Toolbar, palette, side panel, buttons and fields |
| `--of3d-ed-line` | `#c9d1da` | Panel borders |
| `--of3d-ed-muted` | `#46525e` | Headings and help text |
| `--of3d-ed-warning-text` | `#7a4d00` | Warnings in the side panel |
| `--of3d-ed-stage` | `#e9edf1` | Behind the plan when there is no 3D view |
| `--of3d-ed-grid` | `#9aa5b1` | Plan grid |
| `--of3d-ed-ink` | `#2f3b47` | Items in the plan |
| `--of3d-ed-accent` | `#1f5fae` | The selected item, the track being drawn, pressed buttons |
| `--of3d-ed-error` | `#b3261e` | Items with errors, error text |
| `--of3d-ed-warning` | `#a86b00` | Items with warnings |
| `--of3d-ed-link` | `#5b6876` | Dashed links between items that do not touch |
| `--of3d-ed-paper` | `#fff` | Port and marker fills, label halos |

`theme: 'dark'` sets dark values for all of them. The plan reads them each time it is drawn. The class names (`.of3d-ed`, `.of3d-ed-bar` and so on) are not part of the API and may change in a minor release: use `parts` and these properties instead.

**Translation.** `editorStrings` makes `EditorStrings` from your entries and throws a RangeError on a key that is not an editor string, which catches typos. To pass a whole app catalogue, say so:

```ts
import { editorStrings } from 'openflow3d/editor';
import { mountLayoutEditor } from 'openflow3d/editor/three';

const catalogue: Record<string, unknown> = { run: 'Starten', edit: 'Bearbeiten', appTitle: 'Studio' };
mountLayoutEditor(document.getElementById('editor')!, {
  strings: editorStrings(catalogue, { ignoreUnknown: true }), // appTitle is left out
});
```

Problems (`model.issues()`) keep their English `message`, and each also has a stable `code` and `params` for your own text:

| `code` | Severity | `params` |
|---|---|---|
| `required` | error | `key`: the missing field |
| `unknownField` | error | `key`: the field the format does not have |
| `unknownNode` | error | `key`, `value`: the id named that is not there |
| `duplicateId` | error | `key`, `value`: the id used twice |
| `invalid` | error | `key`: any other value the validator turns down (show `message`, or your own text for the field) |
| `buildFailed` | error | none: building failed in another way |
| `trackNotJoined` | warning | `to`: the track it ends on, at the same height, but does not lead into, itself or through a station, aisle or lift |
| `trackLeadsNowhere` | warning | none |
| `nothingLeadsIn` | warning | none |

`key` is the last name in `path`; the issue's `id` and `field` say which item and field it is about. Codes are stable in 1.x: new ones may be added, none renamed. The schema's help for a field (`model.fields(id)`, `description`) comes with `code`, `<node type>.<key>` such as `track.speed`, to look a translation up by; `min`, `max` and `options` are the numbers and choices it may mention.

## The model

`LayoutModel` (from `openflow3d/editor`) is the editor without a page. Every change is an `Edit`, plain data: `add`, `remove`, `set`, `move`, `rotate`, `moveEnd`, `extend`, `connect`, `disconnect` and `scenario`. `applyEdit(scenario, edit)` gives a new scenario and leaves the old one as it was. The model keeps the steps for undo and redo, and `history` lists them as labels and edits, so replaying them on the loaded scenario gives the current one. That holds while there have been at most `historyLimit` steps (default 500): past that, the oldest steps are dropped and can no longer be replayed or undone.

Load a scenario, change nothing, and `exportScenario()` is equal to it, with its keys in the same order (a test checks this for every example scenario and every cookbook pattern). An edit changes only what it is about.

```ts run
import { LayoutModel, emptyLayout } from 'openflow3d/editor';
import { runScenario, validateScenario } from 'openflow3d';

// A source, a 6 m track and a sink (emptyLayout), with a grid of 0.5 m.
const model = new LayoutModel(emptyLayout('Pack line'), { grid: 0.5 });

// A spur from the end of track-1: an arc to the side, then straight on. It starts
// on track-1's end, so track-1 leads into it (a divert: track-1 now has two exits).
const spur = model.drawTrack([6, 0], [{ to: [8, 2], arc: true }, { to: [8, 5] }]);
// A station dropped on the spur's end becomes its exit, facing along it.
const pack = model.place('station', [8, 5.2]);
// The station's output: a sink, and half the loads go to the station.
const done = model.place('sink', [8, 7]);
model.connect(pack, done);
model.setField('in', 'load', { dest: ['out', pack] });

console.log(model.junctions().map((j) => `${j.kind} at ${j.id}: ${j.ids.join(', ')}`));
console.log(model.issues({ build: true }).filter((i) => i.severity === 'error')); // []

// Every step can be undone; the export is an ordinary scenario.
model.rotate(pack, 90);
model.undo();
const scenario = model.exportScenario();
if (validateScenario(scenario).length) throw new Error('the edited layout should validate');
const { sim } = runScenario(scenario, { duration: 1800 });
console.log(`${spur} carried loads to ${pack}:`, sim.metrics.snapshot()[`${pack}.processed`]);
```

Changes that belong together are one undo step: call `begin(label)`, make the changes (a drag calls `dragEnd` or `move` on every pointer move), then `commit()`, or `cancel()` to go back. `snapTo` snaps a point to the nearest port (a track's start or end, a station's in or out, a sink) and else to the grid; `hitTest` finds the item under a point; `ports`, `connections`, `junctions`, `shapes` and `bounds` describe the layout for drawing.

`mountLayoutEditor` takes the model's options (`grid`, `snap`, `snapRadius`, `height`, `historyLimit`) and also `strings` (every visible text, for translation, as `EditorStrings`), `preview: false` (no 3D view under the plan), `viewOptions` (models, lighting, theme and so on for the views it makes), `createView` (your own view factory), `shareRenderer` (pass your factory the editor's renderer), `parts`, `theme`, `onChange`, `onViewDispose`, `onLook`, `onExport` (default: download `<name>.json`) and `settle`.

## More equipment in the palette

The palette holds the core's node types. Others are added with
`registerPaletteKind`, such as the stacker crane, cube storage and tugger train
of [openflow3d/equipment-extra](equipment-extra.md):

```ts
import 'openflow3d/equipment-extra';
import { EXTRA_PALETTE_KINDS } from 'openflow3d/equipment-extra';
import { registerPaletteKind } from 'openflow3d/editor';

registerPaletteKind(...EXTRA_PALETTE_KINDS);
```

On a page without a bundler, load `openflow3d-equipment-extra.js` with
`openflow3d-editor.js` (in either order) and they join the palette. A kind
added this way places a starting node that passes the checks (with a sink for
its output), is drawn in the plan by its size at its position (or by its
route), moves and turns like the others, and its properties are edited by
their values' kinds (numbers, text, a node it leads to, a position, or JSON).

A kind can say where it is drawn: `offset(node)` gives the box's centre from
the node's position as `[along, across]` (the crane runs forward from its P/D
station, the cube grid from its corner), and `line(node)` gives a route to draw
and pick by instead of a box (the tugger train's loop).

## Limits

- Footprints in the plan are rough rectangles for picking (the 3D view under the plan shows the real shape).
- Tracks are drawn flat (at `height`, default 0.8 m, or the height of the end they start from). Climbs, spirals and other segments can be typed into the `path` field.
- A sorter's inducts and chutes, a fleet's waypoints and lanes, a crew's walking graph, demand, failures and KPIs are edited as JSON in the properties panel or kept as loaded; they are not drawn as handles.
- Very large layouts (hundreds of nodes) redraw the whole plan on each change; that is fast enough for the example scenarios.
