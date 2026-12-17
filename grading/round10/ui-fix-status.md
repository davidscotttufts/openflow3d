# Round 10 UI fixes: stopping point

Worktree: <dev>/of3d-r10-ui (branch round10-ui). Nothing committed, no stashes.
No process of mine is running. No deliberate break is left in. No file is known to be in a bad state.

Untracked files that must be added to the commit:
- src/operations/strings.ts (imported by src/operations/react/common.ts and src/operations/handover-page.ts)
- test/view-r10.test.ts
- test/react-r10.test.tsx

## Findings

| # | State |
|---|---|
| 1-14 | fixed |
| 15 | done, docs only as decided (hours run on after midnight; `formatTime` changes it) |
| 16 | fixed |
| 17 | done: tests for all 25 listed breaks, plus cinema-smooth |

Half done: none. Not started: none. None of the findings was wrong.

## Tests added

All were seen to fail without the fix (pre-fix source put back) or with the break applied,
and to pass with the source restored. Findings 5 and 6 were reverted together, and 11 and 16
together; each has its own failing test.

| Test file | Findings | Breaks (finding 17) |
|---|---|---|
| test/view-r10.test.ts (new) | 5, 6, 8 | view-notify-paused, view-hover-id, heat-ramp |
| test/react-r10.test.tsx (new) | 3, 4, 13 (Gantt) | kpi-back, frame-trailing, gantt-zoom |
| test/operations-react.test.tsx | 1 | doorboard-ready, trucks-keep |
| test/r3f.test.tsx | 2 | r3f-dispose |
| test/equipment-check.test.tsx | 7 | eq-mark |
| test/cinema.test.ts | 9 | cinema-smooth |
| test/cinema-view.test.ts | 10 | |
| test/staffing.test.tsx | 11, 16 | staff-diff, staff-work |
| test/site-overlay.test.tsx | 12 | follow-orbit, follow-plan |
| test/plan-actual.test.tsx | 13 (PlanChart) | plan-done, plan-table, plan-band |
| test/handover.test.ts | 14 | handover-late, handover-hours |
| test/stock-view.test.tsx | | stock-held, stock-rest, stock3d |
| test/floor-heat.test.tsx | | floor-top |
| test/inspect.test.tsx | | inspect-late |
| test/walk.test.ts | | walk-side |

Gap: finding 14 is tested through `handoverPage` only. The React screens share the merge
function, but partial nested strings have no test of their own there.

## Checks run and passed on the final source

- npx tsc --noEmit -p .
- npx tsc -p tsconfig.build.json
- api --write, then api --check: "Public API only adds to v1.0.0-rc.8"
- check:docs
- vitest: the 50 affected test files, 592 tests
- scripts/build-standalone.mjs: exit 0, budgets not raised. openflow3d.js 307.8 KiB gzipped
  (no change at 0.1 KiB), headroom 2.2 KiB

API note: `GanttStrings.chart` and `PlanChartStrings.locale` are required members, like their
neighbours. The `strings` props are Partial, but code declaring a complete object of either
type must add them.

## Not run

- check:react18
- the full vitest suite
- anything in a real browser (tests use jsdom and stub renderers)
- a USD export opened in an external viewer
- anything merged with the other fix branches: after merging, rerun api --write / --check and
  the bundle build (shared api/signatures.json and openflow3d.js headroom)

## Seen in the code, not changed or reproduced (outside the findings)

- In a paused view, the hover tint isn't redrawn until the next sync.
- FloorHeatBar doesn't redraw its tiles when a plain `site` object is replaced while paused.
