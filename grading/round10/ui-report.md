# Round 10, UI and rendering (openflow3d main at 7e9015a)

Worktree: <scratch>/r10-ui. Probes are in its `_grade/` folder; run one with
`nice -n 15 npx vitest run --maxWorkers=1 _grade/<file>`. Verbatim output of all of them is in the appendix.
No browser was used: everything ran in jsdom with a renderer that draws nothing.

## Grades

| Feature | Grade | Evidence | Break caught (one of them) |
|---|---|---|---|
| FlowView: seek, views, picking, labels | C | Seeking is right; pause+play in one frame adds a permanent extra loop | view-seek-sync: floor-heat.test.tsx |
| Walk, ride along, rider selection | C | Riding works; the label of a selected rider is never placed | ride-pitch: view.test.ts |
| Models, slots, level of detail | A, narrow | On-screen tint right with tint true and false; no fault found; not all of models.ts read | models-lod: models.test.ts |
| Utilisation/congestion heat, callout labels | B | Heat figures equal a fresh run after 6 mixed seeks; the colour direction is untested | labels-declutter: view-demo-ui.test.ts |
| USD export | C | Modelled loads are exported in the wrong colour | usd-matrix: usd.test.ts |
| WebGPU choice and fallback | A, logic only | Fallback logic right by test; pixels not seen | webgpu-auto: webgpu.test.ts |
| openflow3d/cinema | B | Normal blends smooth; a shot shorter than its blend jumps 10.5 m; dispose order throws | cinema-arc: cinema.test.ts |
| React component and UI kit | C | KpiPanel stays on an old value; GanttChart throws when its log shrinks | kpi-gap: react-r9.test.tsx |
| r3f FlowScene | C | Under StrictMode a scene added later draws no loads | r3f-moved: r3f.test.tsx |
| Accessibility and strings | B | Names, keys and live region work; two texts can't be translated | i-key: view-r8.test.ts |
| Operations boards (doors, trucks, orders, plan, stock, inspector) | C | Right after seeks; wrong when a prop changes while paused | door-late: operations-react.test.tsx |
| Staffing chart | B | Right over two days; old results stay after a failed comparison | staff-esc: staffing.test.tsx |
| Equipment viewer and check | C | Marks of one machine are shown for another | eq-look: equipment-check.test.tsx |
| Handover page | B | Escaping right; partial strings print "undefined"; two figures untested | esc: handover.test.ts |
| Operations in 3D (follow, floor heat, zones, stock colours) | B | No leak over remounts, right after seeking back; weak tests | floor-back: floor-heat.test.tsx |

"A, narrow" and "A, logic only" mean that nothing was found wrong and a break was caught, but that I looked at less than for the others.

## Findings, most severe first

### 1. bug: operations screens ignore changed props while the view is paused
- Where: src/operations/react/common.ts:29 (`useSite`), with src/react/context.ts:43 (`useFrameValue`).
- Commands: `_grade/a.test.tsx` (stock, inspector), `_grade/g.test.tsx` (orders, doors, inspector).
- Output, all in `<OpenFlowView autoplay={false}>`, 400 to 600 ms after the change:
  - StockView, SKU-0002 chosen (typed or by prop): "SKU-0002: 5 in stock, in 0 aisles" and "0 with the item chosen". There are 5, in 1 aisle.
  - Inspector, null to team/person/0: "There is no team/person/0 at this time." That person exists.
  - Inspector, truck north-1 to north-2: still the whole card of north-1.
  - OrderProgressChart, `by` from service to truck: still the rows express and standard; should be north-1, south-1, north-2, south-2.
  - DoorBoard, `ahead` from 0 to 1e6: free, loading; should be booked, loading.
- Expected: the new answer at once. Clicking through things in a paused view is the normal way to use these.
- Cause: the value read at the last frame is stored and returned; a paused view sends no frame, so nothing reads again.
- Fix: read during render and use the frame value only to trigger a render, or read again when the inputs change.
- Not reproduced, same path by reading: `keep` of TruckLists and a new `site`.

### 2. bug: r3f FlowScene added after the first render draws no loads under StrictMode
- Where: src/r3f/index.tsx:118 (`built.layer.dispose()` in an effect cleanup) and src/three/loads.ts:245 (`removeFromParent`).
- Command: `_grade/h.test.tsx`.
- Output: later mount, strict=false: in sim 5, drawn [5]. Later mount, strict=true: in sim 5, drawn "NO loads group in the scene".
- Limits: a FlowScene in the first render of a real `<Canvas>` is fine (drawn [5]), as is a rebuild by theme. It needs StrictMode, so a development build, and a FlowScene that mounts later, such as after its scenario has loaded.
- Cause: StrictMode runs cleanup and setup again with the same memo value. Cleanup takes the group out of the scene for good; nothing puts it back.
- Expected: the same picture as without StrictMode.
- Fix: don't detach in the cleanup (r3f removes the primitive itself), or build in the effect.

### 3. bug: KpiPanel can stay on an old value while paused
- Where: src/react/KpiPanel.tsx:115.
- Command: `_grade/a.test.tsx`. Paused, seek(20) then seek(50) at once, then wait 1 s.
- Output: panel T20; clock 00:00:50; sim 50.
- Expected: T50. Dragging the seek slider while paused does this.
- Fix: a trailing timer, as `useFrameValue` has.

### 4. bug: GanttChart breaks when its log gets shorter
- Where: src/react/GanttChart.tsx:263 (`rows[cur.row]!.segs`), :205 (`win`), :212 (`active`).
- Command: `_grade/a.test.tsx`.
- Output: from 3 rows to 1, then ArrowRight: "TypeError: Cannot read properties of undefined (reading 'segs')". Zoomed at a late time, then a log of 0 to 100 s: 0 bars, ticks 00:16:00 to 00:16:30.
- Expected: cursor and zoom move inside the new log. A backward seek shortens the log.
- Fix: clamp `active` and `win` to the current rows and range.

### 5. bug: pause() then play() within one frame adds a frame loop for good
- Where: src/three/view.ts:562-575 and :1273. pause() doesn't cancel `this.raf`.
- Command: `_grade/a.test.tsx`, five times `pause(); seek(); play()`.
- Output: renders per frame 1 before, 6 after; 6 callbacks pending. After dispose 5 are pending, then 0.
- Expected: one render per frame.
- Fix: `cancelAnimationFrame(this.raf)` in pause().

### 6. bug: the label of a selected person or vehicle isn't placed
- Where: src/three/view.ts:1631-1634 (`placeLabel` returns without a load).
- Commands: `_grade/a.test.tsx`, `_grade/b.test.tsx`.
- Output: "team, person 1", display block, transform "" (the corner of the view). After a load was selected first: "AMR 1 (cars)" at translate(335px, 186px), the place of the load, and still there after a seek and in plan view.
- Expected: at the person or vehicle.
- Fix: use the rider's pose when there is no load.

### 7. bug: EquipmentCheck shows one machine's marks for another
- Where: src/operations/react/EquipmentCheck.tsx:63 (`own`).
- Command: `_grade/b.test.tsx`.
- Output: cars/vehicle/0 marked: "2 of 2 checked, 1 fault". Then `what` is cars/vehicle/1, never checked: "2 of 2 checked, 1 fault".
- Expected: "0 of 2 checked". This is a safety check, so a false "checked" matters.
- Fix: keep `own` per `what`, or reset it when `what` changes.

### 8. bug: USD export gives modelled loads the wrong colour
- Where: src/three/usd.ts:90 (`tint ?? base.color`).
- Commands: `_grade/e.test.ts`, `_grade/d.test.ts`. Load model of colour 884400.
- Output: `tint: true`: 1c1c00 on screen, 3d7cc9 exported. `tint: false`: 884400 on screen, ffffff exported. A plain InstancedMesh 808080 with instance colour ff0000: ff0000 exported.
- Expected: the colour on screen. docs/assets.md:43 says that the tint multiplies the model's colours.
- Fix: multiply base colour by instance colour. I tried that change; usd.test.ts stays green with it, so no test covers this either way.

### 9. gap: cinema jumps when a shot is shorter than its blend
- Where: src/cinema/camera.ts:213-216; not checked in the validation near :470.
- Command: `_grade/i.test.ts`. Largest camera move in 10 ms.
- Output: normal back-to-back blends 0.065 m. A 1 s shot with a 3 s blend, then another blend: 10.538 m at t=11. Overlapping shots: 9.608 m at t=11.
- Cause: the second blend starts from the previous shot's own pose, not from the blended pose on screen.
- Expected: a smooth move, or an error that names the shot.
- Fix: refuse a blend longer than its shot (and a shot that starts inside another's blend), or blend from the blended pose.

### 10. gap: film.dispose() throws if the view was disposed first
- Where: src/cinema/director.ts:263, called first in src/cinema/apply.ts:221.
- Command: `_grade/e.test.ts`.
- Output: "Error: FlowView.renderWith: the view has been disposed; make a new FlowView".
- Effect: by reading, everything after line 221 (trucks, people, yard, building) is then not freed. The order of cleanups in an app is often not under its control.
- Fix: skip the view parts if it is disposed, and go on.

### 11. gap: StaffingChart shows old results after a failed comparison
- Where: src/operations/react/StaffingChart.tsx:154-156 (the reject handler keeps `result`), :315 (opacity).
- Command: `_grade/b.test.tsx`.
- Output: "It couldn't be tried: boom", and under it "Done 122 152 +30 ... more than chance" at opacity 1.
- Expected: no results, or clearly marked as of earlier changes.
- Fix: clear `result`, or keep it dimmed with a note.

### 12. gap: ids of people in 3D aren't accepted by the inspector
- Where: src/three/handling.ts:539 (`/member/`).
- Command: `_grade/f.test.tsx`.
- Output: `view.riders` gives team/member/0; `inspect(site, { worker: 'team/member/0' })` gives nothing. The inspector uses team/person/0. Vehicle ids are the same in both.
- Expected: a person clicked in 3D can be passed on, or the docs say how to convert. I found no mention in docs.
- Fix: one id, or accept both.

### 13. gap: text that can't be translated
- src/react/GanttChart.tsx:504: `aria-roledescription="Gantt chart"` stays English with other strings given (`_grade/c.test.tsx`), though GanttStrings says it covers all text shown or announced.
- src/operations/react/PlanChart.tsx:25: `toLocaleString('en')`, so always 1,234. By reading; not run with a large number.
- Fix: a string and a locale.

### 14. nit: handover page prints "undefined" for partly given strings
- Where: src/operations/handover-page.ts:116 (shallow merge).
- Command: `_grade/c.test.tsx`, `strings: { head: { door: 'Tor' }, ... }`.
- Output: "Tor|undefined|undefined|...". TypeScript asks for full records, so this needs plain JavaScript. The other screens merge deeply.
- Fix: the same merge and check as the screens.

### 15. nit: times after midnight run on
- Where: src/operations/react/common.ts:33 (`hourMinute`).
- Command: `_grade/c.test.tsx`.
- Output: "Leaves by 24:33", "Shift handover at 24:17", columns 24:00 to 28:00. StaffingChart uses the time of day.
- `formatTime` can change it. Fix: say so in the docs of the screens, or show day and time.

### 16. nit: StaffingChart calls onChanges([]) on mount under StrictMode
- Where: src/operations/react/StaffingChart.tsx:141 (the `first` ref).
- Command: `_grade/b.test.tsx`. Output: onChanges on mount: [[[]]]. The component's own test expects no call before a change.
- Fix: compare with the last value told.

### 17. gap: many drawn figures have no test
26 of 52 deliberate breaks survived, listed below. The tests check headings, callbacks and the model functions, but mostly not the numbers and shapes drawn from them. The most important:
- PlanChart draws bookings as the work done, in the line and in the table.
- StaffingChart shows the old value in the "Changed" column.
- Handover page shows 1 minus the chance of being late, and swaps needed and possible hours.
- Heat colours are upside down.
- Strafing in the walk view goes the wrong way when facing diagonally.
- test/site-overlay.test.tsx "follows with the camera, keeping its direction" moves its target by 0 m (measured in `_grade/follow.test.tsx`), so its camera assertion can't fail.

## Break-the-code checks

52 breaks, one at a time, each restored: 26 caught, 26 survived. "Survived" means in the test files named, which I chose by searching the tests for the component; I did not run the full suite. Script: `_grade/brk.py`.
One more break (the label step made negative) looped without end and was stopped; it is not counted.

### Survived
- `view-notify-paused` **src/three/view.ts:549**
  - change: `'this.speedValue = v;\n    this.notify();'` -> `'this.speedValue = v;'`
  - stayed green: test/view.test.ts test/react.test.tsx test/react-view.test.tsx test/react-r9.test.tsx test/react-r8.test.tsx test/react-r7.test.tsx test/view-r8.test.ts test/embed-protocol.test.ts
- `view-hover-id` **src/three/view.ts:1704**
  - change: `'this.loads.hoveredId = id;'` -> `'this.loads.hoveredId = null;'`
  - stayed green: test/view.test.ts test/view-r5.test.ts test/view-r6.test.ts test/view-r7.test.ts test/view-r8.test.ts test/view-r9.test.ts test/react-view.test.tsx test/three.test.ts test/render-r4.test.ts
- `walk-side` **src/three/walk.ts:192**
  - change: `'const dx = c * forward - s * side;'` -> `'const dx = c * forward + s * side;'`
  - stayed green: test/walk.test.ts test/view.test.ts test/view-r6.test.ts test/view-r7.test.ts test/view-r8.test.ts
- `heat-ramp` **src/three/heat.ts:160**
  - change: `'else heatColor(v, p.material.color);'` -> `'else heatColor(1 - v, p.material.color);'`
  - stayed green: test/view.test.ts test/view-r6.test.ts test/r4-backlog.test.ts test/phase3.test.ts test/phase2.test.ts test/three.test.ts test/view-r8.test.ts test/react-view.test.tsx test/embed-protocol.test.ts test/mount-warmup.test.ts test/mcp-app-mount-error.test.ts
- `cinema-smooth` **src/cinema/camera.ts:320**
  - change: `'const ti = t - (w * i) / (N - 1);'` -> `'const ti = t;'`
  - stayed green: test/cinema.test.ts
- `kpi-back` **src/react/KpiPanel.tsx:85**
  - change: `'if (sim.time < lastTime - 1e-6) {\n        series.current.clear();\n        nextSample.current = 0;\n      }'` -> `''`
  - stayed green: test/react.test.tsx test/react-r8.test.tsx test/react-r9.test.tsx test/react-view.test.tsx
- `frame-trailing` **src/react/context.ts:71**
  - change: `'else if (!timer) timer = setTimeout(read, wait);'` -> `''`
  - stayed green: test/react.test.tsx test/react-r7.test.tsx test/react-view.test.tsx test/operations-react.test.tsx
- `gantt-zoom` **src/react/GanttChart.tsx:225**
  - change: `'setWin(clampWin(at - (at - a) * factor, at + (b - at) * factor))'` -> `'setWin(clampWin(a, a + (b - a) * factor))'`
  - stayed green: test/gantt.test.tsx
- `r3f-dispose` **src/r3f/index.tsx:118**
  - change: `'built.layer.dispose();'` -> `''`
  - stayed green: test/r3f.test.tsx
- `doorboard-ready` **src/operations/react/DoorBoard.tsx:76**
  - change: `'t.leaveBy(clock(d.leaveBy))'` -> `'t.leaveBy(clock(d.ready ?? 0))'`
  - stayed green: test/operations-react.test.tsx
- `trucks-keep` **src/operations/react/TruckLists.tsx:65**
  - change: `'<= keep);'` -> `'<= 2 * keep);'`
  - stayed green: test/operations-react.test.tsx
- `plan-band` **src/operations/react/PlanChart.tsx:100**
  - change: `'sy(p.forecast!.low)'` -> `'sy(p.forecast!.middle)'`
  - stayed green: test/plan-actual.test.tsx
- `plan-done` **src/operations/react/PlanChart.tsx:208**
  - change: `'d={path(points, (p) => p.done)}'` -> `'d={path(points, (p) => p.booked)}'`
  - stayed green: test/plan-actual.test.tsx
- `plan-table` **src/operations/react/PlanChart.tsx:147**
  - change: `"<td>{p.done === undefined ? '–' : round(p.done)}</td>"` -> `"<td>{p.done === undefined ? '–' : round(p.booked)}</td>"`
  - stayed green: test/plan-actual.test.tsx
- `stock-held` **src/operations/react/StockView.tsx:73**
  - change: `'held += chosen ? c.itemHeld : c.held;'` -> `'held += c.held;'`
  - stayed green: test/stock-view.test.tsx
- `stock-rest` **src/operations/react/StockView.tsx:83**
  - change: `'bar(first, stored - first,'` -> `'bar(first, places - first,'`
  - stayed green: test/stock-view.test.tsx
- `inspect-late` **src/operations/react/Inspector.tsx:117**
  - change: `'late = d.late;\n    tasks'` -> `'tasks'`
  - stayed green: test/inspect.test.tsx
- `staff-diff` **src/operations/react/StaffingChart.tsx:332**
  - change: `'<td style={cell}>{n(d.variant.mean)}</td>'` -> `'<td style={cell}>{n(d.base.mean)}</td>'`
  - stayed green: test/staffing.test.tsx
- `staff-work` **src/operations/react/StaffingChart.tsx:243**
  - change: `"d={line(after, 'needed')}"` -> `"d={line(after, 'possible')}"`
  - stayed green: test/staffing.test.tsx
- `eq-mark` **src/operations/react/EquipmentCheck.tsx:113**
  - change: `'viewer.current?.mark(i, found[i])'` -> `'viewer.current?.mark(i, undefined)'`
  - stayed green: test/equipment-check.test.tsx
- `floor-top` **src/operations/floor-heat.ts:92**
  - change: `'heatColor(t.value / top, color)'` -> `'heatColor(0, color)'`
  - stayed green: test/floor-heat.test.tsx
- `follow-plan` **src/operations/follow.ts:216**
  - change: `'view.plan.position.z += by.z;'` -> `''`
  - stayed green: test/site-overlay.test.tsx
- `stock3d` **src/operations/three.ts:85**
  - change: `'load.data.sku === want ?'` -> `'load.data.sku !== want ?'`
  - stayed green: test/stock-view.test.tsx
- `handover-late` **src/operations/handover-page.ts:162**
  - change: `'esc(percent(t.late.share))'` -> `'esc(percent(1 - t.late.share))'`
  - stayed green: test/handover.test.ts
- `handover-hours` **src/operations/handover-page.ts:184**
  - change: `'${esc(x.needed.toFixed(1))} / ${esc(x.possible.toFixed(1))}'` -> `'${esc(x.possible.toFixed(1))} / ${esc(x.needed.toFixed(1))}'`
  - stayed green: test/handover.test.ts
- `follow-orbit` **src/operations/follow.ts:208**
  - change: `'view.perspective.position.add(by);'` -> `''`
  - stayed green: test/site-overlay.test.tsx

### Caught
- `view-seek-sync` src/three/view.ts:596
  - caught by test/floor-heat.test.tsx "follows the time shown, back too" (3 tests in all)
  - change: `'this.wanted = this.sim.time;\n    this.syncFrame();\n    // Paused'` -> `'this.wanted = this.sim.time;\n    // Paused'`
- `loads-idOf` src/three/loads.ts:221
  - caught by test/models.test.ts "LoadLayer draws loads with a kind model as instanced parts, and picks them"
  - change: `'return i >= 0 && i < b.count ? b.ids[i]! : null;\n    }'` -> `'return i >= 0 && i < b.count ? b.ids[(i + 1) % b.count]! : null;\n    }'`
- `ride-pitch` src/three/view.ts:1025
  - caught by test/view.test.ts "lists the riders, selects one (clearing the load), rides it at eye height and hides its body"
  - change: `'cam.position.copy(want);\n      this.lookAhead.copy(look);'` -> `'cam.position.copy(want).y += 1;\n      this.lookAhead.copy(look);'`
- `labels-declutter` src/three/view.ts:1544
  - caught by test/view-demo-ui.test.ts "do not cover each other when the equipment is close together"
  - change: `'s.dy = s.y - (ob - o.m.h) + 2;'` -> `'s.dy = s.y - (ob - o.m.h) + 40;'`
- `models-lod` src/three/loads.ts:158
  - caught by test/models.test.ts "switches to the far version by distance from the camera" (2 tests in all)
  - change: `'model = model.atDistance(Math.sqrt(dx * dx + dy * dy + dz * dz));'` -> `'model = model.atDistance(0);'`
- `usd-matrix` src/three/usd.ts:131
  - caught by test/usd.test.ts "expands instances into placed copies in world space..."
  - change: `'copy.matrix.multiplyMatrices(o.matrixWorld, m);'` -> `'copy.matrix.copy(m);'`
- `webgpu-auto` src/three/webgpu.ts:56
  - caught by test/webgpu.test.ts "'auto' with navigator.gpu but no adapter uses the plain WebGL renderer, with a warning"
  - change: `"if (want === 'auto' && !r.backend?.isWebGPUBackend) {"` -> `'if (false) {'`
- `cinema-arc` src/cinema/camera.ts:216
  - caught by test/cinema.test.ts "moves continuously through blends (no jumps between frames)"
  - change: `"const u = ease(tr.ease ?? 'smooth', (t - shot.start) / tr.blend);"` -> `"const u = ease('hold', (t - shot.start) / tr.blend);"`
- `cinema-edit` src/cinema/look.ts:143
  - caught by test/cinema-look.test.ts "maps film seconds to simulation time, clip by clip"
  - change: `'- (i ? ends[i - 1]! : 0)) * c.rate'` -> `'- (i ? ends[i - 1]! : 0))'`
- `ofv-heat` src/react/OpenFlowView.tsx:117
  - caught by test/react-view.test.tsx "applies models, heat, bottlenecks and initialView to the live view without rebuilding it"
  - change: `'view.setHeat(heat ?? null);'` -> `''`
- `ofv-dispose` src/react/OpenFlowView.tsx:81
  - caught by test/react-view.test.tsx "a new source together with a live prop change does not touch the disposed view"
  - change: `'fv.dispose();'` -> `''`
- `kpi-gap` src/react/KpiPanel.tsx:103
  - caught by test/react-r9.test.tsx "a forward seek leaves a gap, not a line of copies of the new value" (2 tests in all)
  - change: `'s.ys.push(NaN);'` -> `'s.ys.push(k.value(sim));'`
- `line-scale` src/react/LineChart.tsx:68
  - caught by test/react-r5.test.tsx "keeps negative values inside the chart: all negative, and mixed"
  - change: `'const yMin = trough < 0 ? -niceCeil(-trough) : 0;'` -> `'const yMin = 0;'`
- `gantt-share` src/react/GanttChart.tsx:423
  - caught by test/gantt.test.tsx "has a table of time and share per state, shown on request"
  - change: `'(${pct(r.share[s])})'` -> `'(${pct(r.time[s])})'`
- `r3f-moved` src/r3f/index.tsx:131
  - caught by test/r3f.test.tsx "a backward seek through a Timeline plays on from the new time, not from before the seek"
  - change: `'if (wanted.current === null || moved)'` -> `'if (wanted.current === null)'`
- `door-late` src/operations/site-state.ts:88
  - caught by test/operations-react.test.tsx "follows each door through the day"
  - change: `'late: !!v && behind(d, v),'` -> `'late: false,'`
- `zones-turn` src/operations/zones.ts:108
  - caught by test/site-overlay.test.tsx "names go as the camera comes near, and are read from its side"
  - change: `'(down < 0 ? Math.PI : 0)'` -> `'0'`
- `floor-back` src/operations/floor-heat.ts:102
  - caught by test/floor-heat.test.tsx "follows the time shown, back too"
  - change: `"const off = view.on('frame', () => {"` -> `"const off = view.on('select', () => {"`
- `plan-key-end` src/operations/react/PlanChart.tsx:114
  - caught by test/plan-actual.test.tsx "warns of what is still to come, and can be read with the keyboard and as a table"
  - change: `"e.key === 'End' ? points.length - 1"` -> `"e.key === 'End' ? 0"`
- `inspect-link` src/operations/react/Inspector.tsx:82
  - caught by test/inspect.test.tsx "goes from a truck to an order to who picked it, and closes"
  - change: `'onClick={() => onWhat(to)}'` -> `'onClick={() => onWhat(null)}'`
- `stock-tell` src/operations/react/StockView.tsx:120
  - caught by test/stock-view.test.tsx "finds an item, and tells once"
  - change: `'props.onItem?.(next || undefined);'` -> `''`
- `esc` src/operations/handover-page.ts:92
  - caught by test/handover.test.ts "is one document without scripts, with everything from the files escaped"
  - change: `'/[&<>"\']/g'` -> `'/[&"\']/g'`
- `eq-look` src/operations/equipment-viewer.ts:209
  - caught by test/equipment-check.test.tsx "pairs the list with the numbers, and tells what was found" (3 tests in all)
  - change: `'look(index: number): void {'` -> `'look(index: number): void {\n    if (index >= 0) return;'`
- `orders-cells` src/operations/react/OrderProgress.tsx:87
  - caught by test/plan-actual.test.tsx "is shown as a table with the numbers"
  - change: `'{r.now[k]}'` -> `'{r.total}'`
- `staff-esc` src/operations/react/StaffingChart.tsx:203
  - caught by test/staffing.test.tsx "keeps two shifts of one person apart, and moves one over midnight" (3 tests in all)
  - change: `'e.shiftKey'` -> `'e.ctrlKey'`
- `i-key` src/three/view.ts:500
  - caught by test/view-r8.test.ts "in the walk view S and Shift+S walk back; I reads the summary in every view..."
  - change: `"case 'i':"` -> `''`

## Checked and fine
- Every operations screen with FloorHeatBar, SiteOverlay, KpiPanel, LoadInspector and ControlBar under StrictMode: seek to 300 and back to 50, new source, unmount. No listeners left on 3 views, container empty, no React warnings.
- Orders table and door states equal the simulation's own after seeks to 3000, 15000, 700, 12000 and 8000.
- Utilisation and congestion equal those of a fresh view after 6 seeks forward and back.
- FlowView.seek with NaN, Infinity and "5" gives a clear RangeError; -5 gives 0.
- LineChart with all zeros, one x, huge values, and 200,000 points with a spike (peak kept).
- Door and truck states after midnight; StaffingChart over a two-day scenario.
- CameraPath names every wrong field in a bad script. film.dispose() twice is fine.

## Not checked
- Anything that needs a real browser: WebGL and WebGPU pixels, shaders, the see-through effect, lens and post-processing, colour contrast, real pointer and touch, screen readers, video capture, freeing of WebGL contexts over many mounts.
- React 18: the worktree has React 19.3.1, so StrictMode was tried there only. test/compat has a React 18 entry that I didn't run.
- Not read in full: src/three/models, batch, gallery, equipment, handling, ground, lighting, people, geometry and strings; most src/cinema files besides director, playback, math, look, quality and parts of camera and apply; src/operations/handover.ts.
- USD files were not opened in a USD viewer; colours were read from the scene prepared for export.
- The full test suite, as the brief asks.

## Appendix: output of the probes
The "camera" RangeError in d.test.ts and the ScenarioError in c.test.tsx are mistakes in my own scripts, replaced by i.test.ts and g.test.tsx. The "camera max step" line in e.test.ts uses overlapping shots; see finding 9.

```
=== _grade/a.test.tsx

 RUN  v3.2.7 <scratch>/r10-ui

openflow3d <OpenFlowView>: the "renderer" prop changed, but it is only read when the view is built, so the change is ignored. Give the component a new `key` to rebuild it (see docs/react.md).

## stock item (controlled) while paused: [ 'SKU-0002: 5 in stock, in 0 aisles', 'actual', 5 ]

## stock item typed while paused: [ '', 'SKU-0002: 5 in stock, in 0 aisles' ]
## img: [
  'a1, Left: 21 of 40 places filled, 0 with the item chosen',
  'a1, Right: 19 of 40 places filled, 0 with the item chosen'
]

openflow3d <OpenFlowView>: the "renderer" prop changed, but it is only read when the view is built, so the change is ignored. Give the component a new `key` to rebuild it (see docs/react.md).

## inspector null->p0:  team/person/0There is no team/person/0 at this time.

## inspector p0->p1:  team/person/1There is no team/person/1 at this time.

## kpi after seek 20, 50: [ 'T20', 'clock', '00:00:50', 'sim', 50 ]

## renders per frame before, after: [ 1, 6, 6, 'pending', 6 ]
## after dispose pending: 5
## after: 0

## bars zoomed: 15
## bars after the log went back to 0-100: [ 0, [ '00:16:00', '00:16:10', '00:16:20', '00:16:30', 'a' ] ]
## key after shrink: [ "TypeError: Cannot read properties of undefined (reading 'segs')" ]

## rider label: [ 'team, person 1', 'block', '', 7 ]

 ✓ _grade/a.test.tsx (6 tests) 4897ms
   ✓ stock: item chosen while paused  1920ms
   ✓ inspector: what changed while paused  1169ms
   ✓ kpi panel: last of two quick seeks while paused  1479ms

 Test Files  1 passed (1)
      Tests  6 passed (6)
   Start at  09:07:02
   Duration  9.15s (transform 1.45s, setup 0ms, collect 2.27s, tests 4.90s, environment 1.63s, prepare 99ms)

=== _grade/b.test.tsx

 RUN  v3.2.7 <scratch>/r10-ui

## v0: 2 of 2 checked, 1 fault
## v1, never checked: 2 of 2 checked, 1 fault

## after failure: [
  "It couldn't be tried: boom",
  'FigureAs it isChangedDifferenceDone122152+30 (+30 – +30) more than chanceWait for a person of team (s)58.034.9-23.1 (-23.1 – -23.1) more than chance',
  '1'
]
## strict: onChanges on mount: [ [ [] ] ]


## scene extras: [
  'sun',
  'floor',
  'loads',
  'heat',
  'zone:Z',
  'floor-heat',
  'planned-paths',
  'planned-paths'
]


## views: 3
## listeners left: [ [ 0, 0, 0, 0 ], [ 0, 0, 0, 0 ], [ 0, 0, 0, 0 ] ]
## canvas: [ 33, 45, false ]
## container: 
## errors: [
  [
  ],
  []
]

## load label: [
  'load #2\nat cars\nin system 3 min 0 s',
  'translate(335px, 186px) translateY(-100%)',
  'visible'
]
## rider label: [
  'AMR 1 (cars)',
  'translate(335px, 186px) translateY(-100%)',
  'block',
  [
    'team/member/0',
    'team/member/1',
    'cars/vehicle/0',
    'cars/vehicle/1'
  ]
]
## rider label plan later: translate(335px, 186px) translateY(-100%)

 ✓ _grade/b.test.tsx (4 tests) 2800ms
   ✓ equipment check: another machine  523ms
   ✓ staffing: failed after a good one  411ms
   ✓ strict mode, everything, unmount, remount, new source  1850ms

 Test Files  1 passed (1)
      Tests  4 passed (4)
   Start at  09:07:12
   Duration  6.01s (transform 1.13s, setup 0ms, collect 1.73s, tests 2.80s, environment 1.22s, prepare 55ms)

=== _grade/c.test.tsx

 RUN  v3.2.7 <scratch>/r10-ui

## door: Doorsin→Pulling away · ALeaves by 24:33Next: B, 24:30
## trucks: InboundOutboundA24:10 – 24:33Left 24:16 (in)5 unloadedB24:30 – 24:50Due (in)
## plan texts: [
  '0',     '10',    '20',
  '0:00',  '3:00',  '6:00',
  '9:00',  '12:00', '15:00',
  '18:00', '21:00', '24:00',
  'now'
]
## handover: |Shift handover at 24:17|Shift handover at 24:17|From a simulated run up to now, and a forecast over several runs from there. The hours ahead are those of a usual day.|Where we are|5 loads ahead of the bookings. 5 loads moved, 0 booked to have been.|What to do first|Nothing stands out.|Doors|Tor|undefined|undefined|undefined|undefined|undefined|in|undefined|A|–|24:33|B, 24:30|Trucks until 28:17|undefined|undefined|undefined|undefined|undefined|undefined|B|Due|24:30|24:50|24:39|0%|The hours ahead: work needed / possible, in hours|undefined|24:00|25:00|26:00|27:00|28:00|team|0.0 / 1


## staff ticks: [
  '0:00',  '2:00',
  '4:00',  '6:00',
  '8:00',  '10:00',
  '12:00', '14:00',
  '16:00', '18:00',
  '20:00', '22:00',
  '24:00', 'person/0'
]

## scenario: ScenarioError: Invalid scenario:
  docks.out.staging.depth: unknown field (expected capacity, loadTime, at, columns, pitch, pallets)
  docks.out.staging.capacity: is required
  shipping[0].area: unknown field (expected id, doors, services, waves, hold)
  shipping[0].services[0].lead: is required

## zeros: M2.0,52.0L110.0,52.0L218.0,52.0
## same x: M2.0,29.0L2.0,6.0
## tiny: [ 'x: latest 0, peak 0', '0' ]
## huge: M2.0,52.0L218.0,6.0
## spike: [ 'x: latest 1, peak 99', 4644 ]

## roledescription: Gantt chart
## time fmt: Zustände: 1 resources from 00:00:00 to 00:00:10ResourceBusyBlockedTravelStarvedOff shiftIdleDowna10 s (100%)––––––

 ✓ _grade/c.test.tsx (5 tests) 670ms
   ✓ after midnight  537ms

 Test Files  1 passed (1)
      Tests  5 passed (5)
   Start at  09:07:19
   Duration  3.83s (transform 1.23s, setup 0ms, collect 1.87s, tests 670ms, environment 1.05s, prepare 52ms)

=== _grade/d.test.ts

 RUN  v3.2.7 <scratch>/r10-ui

## model colour 884400, exported: [ [ 'loads:model:0_0', '3d7cc9' ] ]
## 808080 x ff0000: ff0000

## camera: RangeError: CameraPath: shots[1].keys[0].t: unknown field (expected at, position, target); shots[1].keys[0].at: must be a finite number of seconds from the shot start; shots[1].keys[1].t: unknown field (expected at, position, target); shots[1].keys[1].at: must be a finite number of seconds from the shot start; shots[1].keys[2].t: unknown field (expected at, position, target); shots[1].keys[2].at: must be a finite number of seconds from the shot start; shots[2].at: unknown field for a crane shot (expected kind, start, end, ease, transition, fov, title, caption, fallback, target, dist

## edit: [ 10, 10, 19.997999999999998, 100, 103, 103, NaN ]

## seek: RangeError: FlowView.seek: time must be a finite number of seconds, got NaN
## seek: RangeError: FlowView.seek: time must be a finite number of seconds, got Infinity
## seek: RangeError: FlowView.seek: time must be a finite number of seconds, got 5
## t: 0

 ✓ _grade/d.test.ts (4 tests) 445ms
   ✓ usd of a modelled load keeps its colour  400ms

 Test Files  1 passed (1)
      Tests  4 passed (4)
   Start at  09:07:24
   Duration  3.81s (transform 1.34s, setup 0ms, collect 1.88s, tests 445ms, environment 1.22s, prepare 62ms)

=== _grade/e.test.ts

 RUN  v3.2.7 <scratch>/r10-ui

## tint true: on screen 1c1c00, exported: 3d7cc9
## tint false: on screen 884400, exported: ffffff

## film.dispose after view.dispose: Error: FlowView.renderWith: the view has been disposed; make a new FlowView
## twice ok: 1
## plan while directing: [ 'plan', true, true ]
## back to orbit: directing, controls: [ true, true ]


## camera max step per 10 ms: [ 10.278131237690465, 11.009999999999748 ]

 ✓ _grade/e.test.ts (3 tests) 9230ms
   ✓ film: dispose after the view  9079ms

 Test Files  1 passed (1)
      Tests  3 passed (3)
   Start at  09:07:29
   Duration  12.28s (transform 998ms, setup 0ms, collect 1.48s, tests 9.23s, environment 1.19s, prepare 94ms)

=== _grade/f.test.tsx

 RUN  v3.2.7 <scratch>/r10-ui

(node:2842) [THREE_CJS_DEPRECATED] DeprecationWarning: `require("three")` is deprecated and will be removed.
Replace `const THREE = require("three")` with `import * as THREE from "three"`.
(Use `node --trace-deprecation ...` to show where the warning was created)
THREE.Clock: This module has been deprecated. Please use THREE.Timer instead.

## effects: []
## children of root: [ 'openflow3d-equipment', 'loads' ]
## strict false: t 20.0, loads in sim 4, drawn: [ 'Group', [ 4 ] ]

THREE.Clock: This module has been deprecated. Please use THREE.Timer instead.

## effects: [ 'on' ]
## children of root: [ 'openflow3d-equipment', 'loads' ]
## strict true: t 20.0, loads in sim 4, drawn: [ 'Group', [ 4 ] ]

THREE.Clock: This module has been deprecated. Please use THREE.Timer instead.

## after a rebuild: loads in the scene: true

## heat mismatches: 0

## riders -> inspect: [ [ 'team/member/0', false ], [ 'team/member/1', false ] ]

THREE.Clock: This module has been deprecated. Please use THREE.Timer instead.

## later: effects: [ 'on', 'off', 'on' ]
## later: t 20.0, loads in sim 4, scene names: [ 'openflow3d-equipment', 'station:st', 'track:t', 'track:t:rollers' ]

 ✓ _grade/f.test.tsx (6 tests) 1048ms
   ✓ heat after seeks  857ms

 Test Files  1 passed (1)
      Tests  6 passed (6)
   Start at  09:07:43
   Duration  3.92s (transform 1.04s, setup 0ms, collect 1.55s, tests 1.05s, environment 1.08s, prepare 60ms)

=== _grade/g.test.tsx

 RUN  v3.2.7 <scratch>/r10-ui

## before: [
  [ 'express', 'standard' ],
  'Truck north-1NowLeftBooked atdoor-1Booked1:10Has to leave by2:00Loaded17Orders17 orders/1orders/4orders/6orders/13orders',
  8
]

## asked by truck / north-2: [
  [ 'express', 'standard' ],
  'should be',
  [ 'north-1', 'south-1', 'north-2', 'south-2' ],
  'Truck north-1NowLeftBooked atdoor-1Booked1:10Has to leave by2:00Loaded17Orders17 orders/1orders/4orders/6orders/13orders',
  'trucks listed',
  8,
  'doors',
  [ 'free', 'loading' ],
  'should be',
  [ 'booked', 'loading' ]
]

## mismatches after seeks: 0

## riders: [
  {
    id: 'pickers/member/0',
    label: 'pickers, person 1',
    node: 'pickers'
  },
  {
    id: 'pickers/member/1',
    label: 'pickers, person 2',
    node: 'pickers'
  },
  {
    id: 'pickers/member/2',
    label: 'pickers, person 3',
    node: 'pickers'
  }
]
## canvas role: [ 'application', 'Simulation view' ]
## summary: Time 01:23:20. Paused. 76 loads in the system.

 ✓ _grade/g.test.tsx (2 tests) 9501ms
   ✓ screens  9084ms
   ✓ rider click to inspect; gallery of load; aria  416ms

 Test Files  1 passed (1)
      Tests  2 passed (2)
   Start at  09:07:48
   Duration  11.86s (transform 990ms, setup 0ms, collect 1.49s, tests 9.50s, environment 647ms, prepare 46ms)

=== _grade/h.test.tsx

 RUN  v3.2.7 <scratch>/r10-ui

(node:4117) [THREE_CJS_DEPRECATED] DeprecationWarning: `require("three")` is deprecated and will be removed.
Replace `const THREE = require("three")` with `import * as THREE from "three"`.
(Use `node --trace-deprecation ...` to show where the warning was created)
THREE.Clock: This module has been deprecated. Please use THREE.Timer instead.

## later, strict=false: in sim 5, drawn: [5]

You called act(async () => ...) without await. This could lead to unexpected testing behaviour, interleaving multiple act calls and mixing their scopes. You should - await act(async () => ...);

You seem to have overlapping act() calls, this is not supported. Be sure to await previous act() calls before making a new one. 
THREE.Clock: This module has been deprecated. Please use THREE.Timer instead.

## <Canvas>, strict=false: effects on, in sim 5, drawn: [5]

THREE.Clock: This module has been deprecated. Please use THREE.Timer instead.

## later, strict=true: in sim 5, drawn: "NO loads group in the scene"

You seem to have overlapping act() calls, this is not supported. Be sure to await previous act() calls before making a new one. 
THREE.Clock: This module has been deprecated. Please use THREE.Timer instead.

## <Canvas>, strict=true: effects on, in sim 5, drawn: [5]

 ✓ _grade/h.test.tsx (4 tests) 1053ms
   ✓ real Canvas strict=false  571ms
   ✓ real Canvas strict=true  435ms

 Test Files  1 passed (1)
      Tests  4 passed (4)
   Start at  09:08:01
   Duration  4.46s (transform 692ms, setup 0ms, collect 1.34s, tests 1.05s, environment 1.68s, prepare 78ms)

=== _grade/i.test.ts
## back to back, blend ends inside the shot: [ '0.065 m', 'at 21.53' ]
## back to back, shot (1 s) shorter than its blend (3 s): [ '10.538 m', 'at 11' ]
## overlapping shots, second blend starts in the first: [ '9.608 m', 'at 11' ]
## plain cut: [ '12.856 m', 'at 10' ]

```
