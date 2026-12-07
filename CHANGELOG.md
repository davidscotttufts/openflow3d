# Changelog

All notable changes. Versions follow [semantic versioning](docs/api.md).

## 1.0.0-rc.2

Engine gaps found while building a full goods-to-person site on 1.0.0-rc.1:
- **Multi-load lifts:** `StorageAisle` `liftLoads`. A lift carries several loads per trip, dropping them level by level on the way in and collecting from several levels on the way out. The default of 1 leaves results unchanged.
- **Workstation failures:** a `Workstation` can now be a failure target, through the new `Failable` hook (`setDown`), which other non-node equipment can use too.
- **Holding a source:** `Workstation` `holdSource` and `maxHold` keep a source load while an order that needs it is on its way.
- **Hourly rates:** sorter, dock, palletizer and workstation counters are recorded with timestamps, so `ratePerHour` works on them. Counts are unchanged. `Metrics.mark` takes an optional count.

## 1.0.0-rc.1

Release candidate for the first stable release.

- **Stable API:** the public API is frozen and listed in `api/exports.json`, and CI checks it. The policy is in [docs/api.md](docs/api.md).
- **Accessibility:**
  - Keyboard control of the view.
  - A screen-reader summary (`view.summary()`, the S key) and announcements through a live region.
  - Reduced motion: follows `prefers-reduced-motion`; no autoplay and no camera easing.
  - Named, focusable canvas; `aria-pressed` on toggle buttons.
- **Translatable text:** every word the view, the standalone page and the React UI show is in `Strings` (`strings` option). For built pages, use `openflow3d build --strings strings.json`; a `lang` key sets the page language.
- **Docs site and gallery:** `npm run docs` builds `site/docs/` from the Markdown docs, plus a gallery of the examples.
- **Contribution guide.**

## 0.9.0

- **Profiling:** a profiling overlay and `view.stats`.
- **Static batching:** static equipment is batched by material within 40 m cells; draw calls went from 1,974 to 261 at 20,000 loads.
- **Worker runs:** `openflow3d/worker` adds `ScenarioPool` for headless runs in Web Workers.
- **Changed results:** fleet standoffs now resolve by priority and by stepping into a refuge, and loads are served oldest first. This fixed a head-on deadlock.

## 0.8.0

- **New equipment:** loop sorters, workstations with paired ports, fleets (AMR, AGV, forklift), palletizers and depalletizers, truck docks, roller and belt conveyors, and spirals.
- **Extension hooks** for custom equipment: `outlets()`, `busyTimes()` and failable parts.

## 0.7.0

- **Embedding:** the `of3d:1` embed protocol (`connectScene`, `serveEmbed`).
- **OpenWOP:** the viewer plugin (`build --target openwop-plugin`).
- **GPU capture:** `capture.mjs --gpu`.

## 0.6.0

- **Seekable timelines:** a seekable `Timeline` with checkpoints.
- **Capture contract:** `window.render(t)`.
- **Offline pages:** `openflow3d build` writes a single offline HTML page.

## 0.5.0

- **Models:** glTF/GLB model slots with LOD and meshopt.
- **Animation** driven by simulation time.
- **Lighting presets.**
- **Asset tools:** asset inspection and GLB writing.

## 0.4.0

- **Scenarios:** the scenario JSON format with validation and a schema.
- **Demand and failures:** order streams and failure injection.
- **Analysis:** heat maps, A/B comparison and CSV export.

## 0.3.0

- **React:** `<OpenFlowView>` and the UI kit for React 18 and 19, plus an optional react-three-fiber adapter.

## 0.2.0

- **Rendering:** the three.js renderer, with instanced loads, picking, the follow camera, and orbit, plan and ride views.

## 0.1.0

- **Simulation engine:** a deterministic, fixed-step engine with tracks, stations and storage aisles with shuttles and lifts.
