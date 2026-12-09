# Status

Where openflow3d stands, December 9, 2026 (main at 920ba5b). Plans are in [ROADMAP.md](ROADMAP.md), open work in [TODO.md](TODO.md) and changes in [CHANGELOG.md](CHANGELOG.md).

## Summary

- **Release:** 1.0 release candidate. npm has `1.0.0-rc.5` on the `next` tag. Everything since, including all of the AI work (roadmap v1.x, phases 0–6), is on GitHub main only.
- **AI roadmap:** phases 0–6 are implemented. Two items stay open: checking the MCP Apps view in two real hosts, and a published benchmark of assistant-built scenarios (see TODO.md).
- **Quality loop:** every feature is graded A to F by independent graders who haven't seen the fixes. The gaps are fixed with a test that fails on the old code, and the loop repeats. Six rounds have run. Round 7 is paused at the maintainer's request.
- **Tests:** 1,354 on main, all passing. `npm run check` (typecheck, build, tests, API and docs checks) gates every merge.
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

### Scenario tools, CLI, docs (fixes in progress, branch fix-tools-round6)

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
- **Added after round 6 began:** #97 (gallery selection, walk-view racks and mezzanine), #99 (proofs, line sizing, equipment records, draft OpenWOP pack) and #102 (proof digest check).

## In progress

- **Step-cost regression (branch perf-step-cost).** Curve and corner spacing (#74, #86) made a simulation step about 18× slower: 8.4 ms against 0.46 ms for 8,720 loads. The fix gets back to about 0.7 ms with byte-identical results, proved three ways: identical golden KPIs, identical load trajectories on every example and cookbook page, and a differential build that runs the old and new code side by side. A new test counts path lookups per step, so a regression like this fails CI. The README's "about 1.2 ms for 20,000 loads" was measured on an unloaded Apple-silicon laptop. It will be re-stated with the machine and load it was measured on.
- **Scenario tools and CLI fixes (branch fix-tools-round6).** Outputs never overwrite inputs, JSON layouts refuse DXF-only flags, closed-polyline station centres are fixed, mirrored DXF arcs are placed correctly, the capacity knee survives a noisy lowest load, and stricter `runScenario` and `pairResults` checks.

## Measured, and re-measured in round 6

- Waiting times within 0.5% of queueing theory for M/M/1, M/D/1, M/G/1, M/M/2 and tandem queues (docs/validation.md). Re-run row for row.
- Dispatch study, 30 held-out seeds, corridor with reservation traffic: 69.2 → 75.2 loads/h, +6.0 [3.9, 8.0]. With PIBT traffic: +33.6 [20.0, 47.2].
- PIBT grid: 1.85×, 5.14×, 7.73× and 4.10× the loads of reservation at 8, 16, 24 and 32 vehicles. The fleet-wide stall is at most 4.4 s. A single vehicle stands still for up to 24, 58, 124 and 194 s.
- Fulfilment centre: 3 simulated hours in 11.5 s on one core.

## Bundle sizes

`openflow3d.js` is about 303.3 KiB gzipped, against a budget of 305 KiB. The budget was raised twice, from 285 to 300 and then 305 (#88), each time by the maintainer's decision. The page bundles' budget is 285 KiB. The build warns within 2 KiB of any budget, so the next sizeable core feature needs trims or a decision.
