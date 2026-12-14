# Status

Where openflow3d stands, December 13, 2026 (main at 5a2c92c). Plans are in [ROADMAP.md](ROADMAP.md), open work in [TODO.md](TODO.md) and changes in [CHANGELOG.md](CHANGELOG.md).

## Summary

- **Release:** 1.0 release candidate. npm has `1.0.0-rc.6` on the `next` tag, with all of the AI work (roadmap v1.x, phases 0–6). The `latest` tag still points at `1.0.0-rc.2`.
- **AI roadmap:** phases 0–6 are implemented. Two items stay open: checking the MCP Apps view in two real hosts, and a published benchmark of assistant-built scenarios (see TODO.md).
- **Quality loop:** every feature is graded A to F by independent graders who haven't seen the fixes. The gaps are fixed with a test that fails on the old code, and the loop repeats. Six rounds have run, and every round-6 finding below A now has a fix on main. Round 7 is running.
- **Tests:** 1,407 on main, all passing. `npm run check` (typecheck, build, tests, API and docs checks) gates every merge.
- **Results:** the example scenarios' KPIs (the golden snapshot) only change by a decision recorded in the CHANGELOG. The latest such change was #100, which affected the three goods-to-person examples.

## Grades from round 6

Graders worked on main at 0d921aa, with no GPU and a software-WebGL browser. Every finding below A has since been fixed, in the PR shown. **These fixes haven't been regraded yet**, so they stay unconfirmed until round 7.

### AI phases 0–6 (fixes in #96)

| Feature | Round 6 | Fixed |
|---|---|---|
| Decision log, exact replay, DecisionDriver, modelDecider | A | |
| Python openflow3d-gym (Gymnasium, PettingZoo) | A | |
| Learned policies (linear, MLP) | A | |
| Dispatch study, PIBT bench (all figures re-measured exactly) | A | |
| Agents benchmark harness | A | |
| Agents, env server, optimiser, pairedComparison | A− | Missing tests added |
| ScenarioEnv, GP surrogate | B+ | Option checks, "reset() first" errors |
| languageModelDecider | B | Offline replay exact after a fallback |

### Renderer and UI (fixes in #98)

| Feature | Round 6 | Fixed |
|---|---|---|
| Orbit, plan and follow views; gallery; r3f; USD export | A | |
| Walk view, seek, embedding, scene links, React kit, i18n, people, bundle sizes, picking, labels | A− | Tests for 14 surviving mutants |
| Heat maps and callouts, ride view, built pages, MCP Apps view | B+ | MCP Apps view shows mount errors |
| Accessibility, model slots and LOD, WebGPU fallback | B | Tests, LOD warning, WebGPU behaviour documented |
| Static batching | C | Quantized models keep their place and textures |

### MCP server, data, live (fixes in #101)

| Feature | Round 6 | Fixed |
|---|---|---|
| Protocol, limits, budgets, most tools, paths, provenance, shadow mode, synth labels | A | |
| Tasks, arguments, capacity_sweep, sweeps, optimize, OCEL/XES, calibrate, trajectories | A− | Argument, OCEL and doc fixes |
| kpi_series, list_scenarios, readEventLog, startFromState | B+ | Last row, truncation, option checks |
| fitDistribution | B− | Winner always validates |
| explain_bottleneck | C | Agrees with check_scenario on backlogs |

### Scenario tools, CLI, docs (fixes in #106 and #107)

| Feature | Round 6 |
|---|---|
| Agent harness; tutorial, from-simpy, validation, cookbook | A |
| compareScenarios, ScenarioPool | A |
| Most scenario tools, model tools, layout checks, CLI build, import and asset docs | A− |
| SCENARIO_LIMITS, conveyorGraph | B+ |
| CLI run/check, DXF import, capacitySweep, why-openflow3d.md, ROADMAP.md, capacity.md | B |
| README measurable claims | C |
| docs/performance.md (the step-time regression below) | D |

### Not graded in round 6

- **Core engine and equipment:** last graded in round 5. Since then they've gained #86, #87, #94, #100 and #103.
- **Added after round 6 began:** #97 (gallery selection, walk-view racks and mezzanine), #99 (proofs, line sizing, equipment records, draft OpenWOP pack), #102 (proof digest check), #104 (equipment records in pages and for assistants) and #109 (the evidence panel and equipment card in a page runtime of their own, `scene-evidence.js`).

## Since round 6

- **Step cost (#106).** Curve and corner spacing (#74, #86) had made a simulation step about 18× slower, and no test measured it. #106 brings it back with byte-identical results, proved three ways: identical golden KPIs, identical load trajectories on every example and cookbook page, and a differential build that runs the old and new code side by side. Measured back to back on an Apple M5 laptop that was busy with other work:

  | Step | Before the slowdown (5a126db) | Before #106 | After #106 |
  |---|---|---|---|
  | 8,720 loads | 0.45–0.47 ms | 8.3–8.5 ms | 0.69–0.70 ms |
  | 20,000 loads | 2.5–3.1 ms | 23.4 ms | 2.45–2.50 ms |

  `test/step-cost.test.ts` counts path lookups per step, so a regression like this now fails the build. The docs say "about 2.5 ms" for 20,000 loads. The README now says the same (#109).
- **Scenario tools and CLI (#107).** Outputs never overwrite inputs, JSON layouts refuse DXF-only flags, closed-polyline stations sit at their centroid, mirrored DXF entities are placed correctly, the capacity knee is the highest load kept up with, and `runScenario`, `pairResults` and the validator check more.
- **Load overlaps (#100, #103).** Totes no longer stand inside one another at pick stations, aisle infeeds or fleet pickups. #100 changed the goods-to-person results (lines picked per hour 870→898, 728→736 and 939→889, none significant over 10 paired seeds). Its guard is on by default, which also slows a user station whose feed ends exactly at it (600→546/h in a test). The fix is to end the feed a load length short. #103 changed no results.

## Measured, and re-measured in round 6

- Waiting times within 0.5% of queueing theory for M/M/1, M/D/1, M/G/1, M/M/2 and tandem queues (docs/validation.md). Re-run row for row.
- Dispatch study, 30 held-out seeds, corridor with reservation traffic: 69.2 → 75.2 loads/h, +6.0 [3.9, 8.0]. With PIBT traffic: +33.6 [20.0, 47.2].
- PIBT grid: 1.85×, 5.14×, 7.73× and 4.10× the loads of reservation at 8, 16, 24 and 32 vehicles. The fleet-wide stall is at most 4.4 s. A single vehicle stands still for up to 24, 58, 124 and 194 s.
- Fulfilment centre: 3 simulated hours in 11.5 s on one core.
- Simulation step: about 0.7 ms for 8,720 loads and 2.5 ms for 20,000 (above).

## Bundle sizes

Sizes with all of round 7's fixes merged. `scene-evidence.js` and `openwop-viewer.js` are within 2.5 KiB of their budgets, so the next sizeable feature there needs trims or a decision:

| Bundle | Size (gzipped) | Budget |
|---|---|---|
| `openflow3d.js` | 306.2 KiB | 310 KiB |
| `scene-evidence.js` | 285.7 KiB | 287 KiB |
| `openwop-viewer.js` | 282.9 KiB | 285 KiB |
| `scene.js` | 282.7 KiB | 285 KiB |
| `mcp-app.js` and `view.js` | 254.4 KiB | 285 KiB |
| `worker.js` | 64.8 KiB | 80 KiB |
| `openflow3d-tools.js` | 35.3 KiB | 40 KiB |

Pages that show proofs or equipment records load `scene-evidence.js`; other pages load the smaller `scene.js` (#109). The `openflow3d.js` budget has been raised three times, from 285 to 300, then 305 (#88), then 310 for round 7's correctness fixes, each time by the maintainer's decision. `scene-evidence.js` was raised from 285 to 287 KiB for the same round: most of its extra size is the SHA-256 code the evidence check needs.
