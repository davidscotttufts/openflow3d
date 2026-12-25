# React and react-three-fiber

openflow3d has two React entry points:

- `openflow3d/react`: `<OpenFlowView>` and a small UI kit (`ControlBar`, `KpiPanel`, `LoadInspector`, `LineChart`, `CapacityCurve`, `ScenarioSliders`). It works with React 18 and 19 and does not need react-three-fiber. The view owns its canvas, camera, lights and controls.
- `openflow3d/r3f`: `<FlowScene>`, the simulation as a react-three-fiber scene graph, for apps that already have a `<Canvas>`. This entry is experimental: it may change in a minor version, it has fewer features than `<OpenFlowView>` (see below), and its tests run in jsdom with a renderer that draws nothing, so they check the scene graph and playback, not pixels.

## `<OpenFlowView>`: which props rebuild the view

| Prop | On change |
|---|---|
| `source` | Rebuilds the view (a new FlowView; `onReady` is called again). |
| `speed` | Applied to the live view. |
| `models` | Applied to the live view (`setModels`). The library stays yours to dispose. |
| `heat` | Applied to the live view (`setHeat`). |
| `bottlenecks` | Applied to the live view (`setBottlenecks`). Compared by value, so an inline `{ threshold: 0.9 }` is fine. |
| `motion` | Applied to the live view (`setMotion`). Compared by identity: keep a `loadMotion(...)` in `useMemo` (or outside the component), else each render sets it again. |
| `initialView` | Switches the live view to it (`setView`). |
| `onReady`, `onSelect`, `onContextLost`, `onContextRestored` | The latest callbacks are used; no rebuild. |
| everything else (`theme`, `lighting`, `quality`, `qualityOptions`, `renderer`, `renderers`, `strings`, `tooltip`, `keyboard`, ...) | Read only when the view is built. To apply a change, give the component a new `key`. |

In development builds (unless your bundler sets `process.env.NODE_ENV` to `'production'`), changing one of these read-at-build props without a new `key` logs a console warning naming the prop, once per prop. Plain objects are compared by value (an inline `theme={{ ... }}` with the same values doesn't warn), and functions are not compared, since inline callbacks change identity on every render.

<!-- ts-prelude
import { runScenario, type HeatKind, type ScenarioSpec, type Simulation, type Timeline } from 'openflow3d';
import { useState } from 'react';
declare const timeline: Timeline;
declare const heat: HeatKind;
declare const scenario: ScenarioSpec;
-->

```tsx
import { OpenFlowView, ControlBar } from 'openflow3d/react';

<OpenFlowView source={timeline} speed={10} heat={heat} bottlenecks={{ threshold: 0.9 }} style={{ height: 600 }}>
  <ControlBar duration={3600} restart />
</OpenFlowView>;
```

Invalid values throw a `RangeError` from the view (a negative or non-finite speed, an unknown heat map, view or lighting preset).

The UI kit takes its text from the view's `strings` (see [accessibility](accessibility.md)); `LineChart`, `CapacityCurve` and `ScenarioSliders` also take a `strings` prop. `KpiPanel` and `CapacityCurve` format numbers in `strings.locale` (the browser's locale when it is empty). `LineChart` labels the top of its scale (and the bottom, when there are values below zero); the latest and peak values are in its accessible description. It leaves out points whose x or y is NaN or infinite (the line has a gap there, and the summary's latest and peak values are finite ones), and draws a long series as the lowest and highest point of each group of samples, about two per pixel column, so 200,000 points stay fast and every peak shows. A `width` or `height` that isn't a number > 0 throws a `RangeError`, in `CapacityCurve` too, and `CapacityCurve` throws a `TypeError` for a `result` without `points`. `ScenarioSliders` throws a `RangeError`, naming the parameter, for a non-finite `min` or `max`, `max` below `min`, a `step` that isn't > 0, or a value that isn't finite. `KpiPanel` charts only the values it saw: a jump over sample times (a seek forward, `startAt`, a long frame at high speed) gives one point at the last sample time reached and a gap before it, not copies of the new value at the times passed over. It throws a `RangeError` for a `sampleEvery` that isn't a number of seconds > 0, a `history` that isn't a whole number >= 1, or a `refreshMs` below 0. A `LineChart` whose series gets shorter while a point is hovered drops the hover.

`useScenario(build, initialValues, options)` gives a `Timeline` rebuilt from time 0 whenever a value changes. `options` are the Timeline's options and are passed on as they are: `seed`, `dt`, `streams`, `recordHistory`, `keepSamples`, `loadHistory` and `checkpoints`. They are compared by value, so an inline object doesn't rebuild the timeline on every render; a changed value does.

A `speed` prop set back to `undefined` puts the view back to speed 1.

Picture settings change on the live view through the ref (`view.setQuality('low')`, or `{ shadows: false, pixelRatio: 1 }`) without a rebuild; see [Inside another React app](embedding.md#inside-another-react-app) for that, unmounting and context loss.

## `<FlowScene>` in your own `<Canvas>`

`<FlowScene>` brings the equipment and loads, nothing else: add your own camera, lights and controls. It advances the simulation on each frame (`playing`, `speed`, `maxStepsPerFrame`) and builds equipment with the same context as `FlowView`, so conveyor supports stop above obstacles and hangers reach `ceiling` (default 6 m).

```tsx
import { Canvas } from '@react-three/fiber';
import { OrbitControls } from '@react-three/drei';
import { FlowScene } from 'openflow3d/r3f';

export function Plant({ sim }: { sim: Simulation }) {
  const [selected, setSelected] = useState<number | null>(null);
  return (
    <Canvas shadows camera={{ position: [18, 14, 18], fov: 45 }}>
      <hemisphereLight args={[0xffffff, 0x8d8d8d, 1.6]} />
      <directionalLight position={[10, 20, 8]} intensity={2.2} castShadow />
      <FlowScene source={sim} speed={10} ceiling={8} theme={{ belt: 0x333333 }} selectedId={selected} onSelectLoad={setSelected} />
      <OrbitControls makeDefault />
    </Canvas>
  );
}
```

`speed` must be a finite number >= 0, `maxStepsPerFrame` a whole number >= 1, `ceiling` a height in metres > 0 and `selectedId` a load id (a whole number >= 0) or null; anything else throws a `RangeError` when the component renders (a `colorOf`, `onSelectLoad` or `onError` that isn't a function, `renderers` that aren't a list of functions, or `models` that aren't a model library, a `TypeError`). Given a `Timeline`, seek it yourself (`timeline.seek(t)`, forward or back): the next frame plays on from the new time. If a part's visual fails to update (a bug in a custom renderer, say), `onError(error, nodeId)` is called; without `onError`, each failing node is reported once with `console.error`, and the frame carries on.

What `<FlowScene>` does not have, compared with `FlowView` / `<OpenFlowView>`: no heat maps or bottleneck callouts, no load or node labels and tooltips, no keyboard control, focusable canvas, live region or `summary()` (the canvas, and so its accessibility, belongs to your `<Canvas>`), no seek control or idle-time checkpoint warming of its own, and no stats overlay. Use `<OpenFlowView>` when you need those.

What rebuilds the scene: a new `source`, `models` or `ceiling`, or a `theme` with different values. The theme is compared by value, so an inline object does not rebuild the scene on every render. When the scene is rebuilt or unmounted, its geometries and materials are freed, except those that belong to the model library (yours to dispose) and the shared material cache.

`drei` is only used in the example; openflow3d does not depend on it.

## Resource states over time: `GanttChart`

`<GanttChart>` draws each resource's states over time (busy, travel, blocked, starved, idle, off, down) from a `recordStates` log; `now="view"` adds a line at the view's current time. [gantt.md](gantt.md) has the recorder, the chart's props and the CLI. Its text, what a screen reader calls it (`chart`) included, is translated with its own `strings`.

```tsx
import { useRef } from 'react';
import { recordStates, type Simulation, type StateRecorder } from 'openflow3d';
import { GanttChart, OpenFlowView, useFrameValue, useView } from 'openflow3d/react';

function States() {
  const view = useView();
  const rec = useRef<{ sim: Simulation; rec: StateRecorder } | null>(null);
  // A fresh log about once a second. A backward seek replaces the simulation, so record the new one.
  const log = useFrameValue(
    view,
    (v) => {
      if (rec.current?.sim !== v.sim) rec.current = { sim: v.sim, rec: recordStates(v.sim) };
      return rec.current.rec.log();
    },
    1000,
    () => false,
  );
  return log ? <GanttChart log={log} now="view" /> : null;
}

<OpenFlowView source={timeline}>
  <States />
</OpenFlowView>;
```

## Where loads went: `<FlowSankey>`

`<FlowSankey>` draws a Sankey diagram of where loads went, from `flowSankey` in `openflow3d/data`: a box per piece of equipment, kind of equipment or zone, as tall as the loads through it, and bands between them as wide as the loads moved. Hovering shows the figures; with focus, the arrow keys move between boxes and Enter reads one and where its loads went; tables of the boxes and links are always there for screen readers, and the Table button shows them. `theme="dark"` or light, and its text is translated with its own `strings`. [sankey.md](sankey.md) has the options and the layout.

```tsx
import { flowSankey } from 'openflow3d/data';
import { FlowSankey } from 'openflow3d/react';

const run = runScenario(scenario, { seed: 1, duration: 3600, recordHistory: true });
<FlowSankey flow={flowSankey(run, { threshold: 20 })} width={900} />;
```
