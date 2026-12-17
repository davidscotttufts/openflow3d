# Round 10: scenarios, CLI and tools (main at 7e9015a)

Stopped early for a handover. Everything under "Findings" was reproduced. Things I suspect but did not settle are listed separately, and so is what is not covered.

Paths are relative to the worktree `<scratch>/r10-tools`. `./o` is my wrapper in `_grade/` that runs `bin/openflow3d.mjs` niced. Scenario files named without a folder are in `_grade/`.

## Grades

| Feature | Grade | Evidence | Break made, and what caught it |
|---|---|---|---|
| Scenario format, schema, validator | B | About 12,500 fuzz mutations: one schema/validator disagreement (`$schema`) and no throws. `{const:-3}` is another, found by hand (finding 15) | Removed the `spacing` bounds in validate.ts: r5-tools. Schema minimum 0 → 1: only the published-file comparison in r7-tools |
| Static checks, KPI name checks | A | 9 cookbook and 6 bundled scenarios: none fail `check`. Broken inputs give clear messages | `reachable` never fails: r2-tools. KPI names always accepted: kpicheck (4 tests) |
| Compare, replications, warm-up | B | run, replicate and pool gave identical KPIs on 11 scenarios, and replicate and pool agreed with a warm-up. Two seeds over-claim on counts (finding 9) | One-sided `significant`: r6-ai. Wrong warm-up divisor: warmup. **Wrong t value for df 5: not caught** |
| Sweeps and sizing | B | Works, refuses bad values. The sample output in the docs is stale (finding 13) | Knee stops at first miss: r7-tools. Mean instead of worst seed: r7-sizing |
| Worker pool | B | Figures equal a direct run. Hangs if a replacement worker cannot start (finding 8) | Worker never returned to idle: worker, pool-node (5 tests) |
| DXF and JSON layout import | C | 1,500 random layouts valid. Wrong wiring when ends are close; diverges lost (findings 3, 4) | Polyline not reversed: dxf-fixtures. Mirrored extrusion: r7-tools |
| CLI | C | Overwrite guards and flag checks hold. `--json` is cut at 64 KiB in a pipe (finding 2) | Overwrite guard: r7-tools-cli (4). Unread-flag check: r8-tools-cli. `--strict` exit: conservation |
| Page builder, standalone bundles | B | Hostile title and name are escaped; embedded scenario equals the input; the two no-bundler scripts run in a Node vm. Not seen in a browser | CSP opened: embed. **`<` escaping removed: not caught** |
| models add, assets inspect | C | The written `offset` misplaces unit-fit models and models later turned (findings 5, 6) | Offset sign flipped: porting-cli |
| Proofs made and checked by the CLI | C | Sound proofs get `fail`; some rc.8 proofs no longer verify, with no explanation (findings 1, 7) | Verdict check off: r8-tools-fix. Stream handling off: conservation. Re-run comparison off: proof. Demand tolerance ×10: r7-proof-checks-fail |
| Cookbook, tutorial, from-SimPy, doc samples | B | Snippet check passes; most documented commands I ran work. Some stated figures are out of date (findings 13, 14) | Cookbook file made invalid: porting, r2-tools, r4-tools. Sample with a wrong property: check-doc-snippets.mjs |
| Packaging | B | `npm pack` dry run: 830 files, 5.3 MB; every export path and bin exists; API only adds to rc.8 | No valid break (see "Not settled") |

## Findings, most severe first

### 1. BUG: sound proofs get the verdict `fail` when arrivals or service times vary a lot
`src/ai/proof.ts:303-313` (demand), `:327` and `:350-359` (utilisation law), `src/core/dist.ts:89` (mean of a normal ignores the clamp at 0).

The tolerances are `4*sqrt(expected/n)+2` and `4/sqrt(done*n)`, which assume a coefficient of variation of at most 1.

- `./o prove burst.json --seeds 5` (interval `{choice:[[2,.95],[400,.05]]}`, 8 h): "demand … set to make 1315 … made 1413 on average (allowed difference 66.87)", verdict fail. Seeds 11-15, 21-25, 31-35 and 41-45 passed.
- `normal.json` (interval `{normal:[20,20]}`): "demand … 1440 … made 1336 (allowed 69.88)", fail.
- `rare.json` (process time `{choice:[[5,.995],[1800,.005]]}`): "utilisation law: pack … busy 17.04% … less than its 479 loads × 13.97 s need (23.24%): the work recorded does not fit", fail with seeds 1-5, 11-15 and 21-25; passed with 31-35 and 41-45.

`node ff.mjs`, 15 proofs of 5 seeds × 8 h each:

| Inputs | Verdict `fail` |
|---|---|
| exponential arrivals, uniform service (control) | 0/15 |
| arrivals lognormal [60,180] | 3/15 (demand) |
| service lognormal [20,60] | 0/15 |
| service 10 s, 2% at 600 s | 1/15 (utilisation law) |
| arrivals normal [60,60] | 2/15 (demand) |

Expected: no failure for a model that does what it says.
Fix: use each distribution's own variance in the tolerance and the clamped mean for a normal; or warn rather than fail when variation is high.

### 2. BUG: `--json` output is cut at 64 KiB through a pipe (seen on macOS)
`bin/openflow3d.mjs:716-717` (`check`), `:761-766` (`prove`). By reading, the same pattern is in `size` (`:812-819`) and `run --json --strict` on a conservation failure (`:680`, `:694`); I did not reproduce those two.

`./o check <line.json 60 times> --duration 100 --json | wc -c` gives 65536; redirected to a file it is 137463 bytes. `./o prove many.json --seeds 2 --json` (400 KPIs): 65536 in a pipe, 188525 in a file. `python3 json.load` on the piped output raises JSONDecodeError.

Cause: `process.exit()` straight after `console.log`.
Fix: set `process.exitCode`, as `deliver` does (`:1507`).

### 3. BUG: layout import wires to the first station or conveyor in reach, not the nearest
`src/scenario/layout.ts:164` (`Math.min(...)`), `:170` and `:224` (`firstIn`).

With `lay1.mjs`: two belts each ending 0.4 m from their own station, the stations 1.2 m apart. Belt 2 is wired to st1; the only sign is "station st2: no conveyor ends at it". With out2 listed before out1, the outputs cross silently (st1 → out2, st2 → out1).

Expected: nearest wins. Fix: choose by distance, and use index only to break ties.

### 4. BUG: a split in an imported layout is lost without a warning
`src/scenario/layout.ts:169-174`, `:246`. docs/import.md does not mention it.

A main belt ending where `left` and `right` both start is wired to `left` only, and `right` gets an invented source at 120/h. A spur starting on the side of a main belt also gets its own source. No warning in either case.

Fix: exit to every conveyor that starts there and split at side starts, or at least warn.

### 5. BUG: `models add` moves unit-fit models off their place
`bin/openflow3d.mjs:1120-1126` writes an `offset` whatever the slot's fit; `src/three/models.ts` (end of `fitModel`) applies it after the unit fit has already centred the model. Shown for `load:tote` and `aisle.shuttle`.

`./o models add aisle.shuttle mm.glb --models m4.json` writes `{"src":"mm.glb","scale":0.001,"offset":[-0.4,0,-0.4]}`. `node fit.mjs` loads it:

- with the written offset: x from -0.9 to 0.1, z from -0.9 to 0.1
- without it: x and z from -0.5 to 0.5 (correct)

So a tote is drawn 40% of its size off its place. `.claude/skills/port-3d-models/SKILL.md:97-98` says unit-fit models are "recentred anyway", which is not what happens.
Fix: write no `offset` for unit-fit slots, and print none in the `assets inspect` suggestion for them.

### 6. BUG: following the skill's "add rotateY" step moves a model placed by `models add`
`bin/openflow3d.mjs:1120-1126`; `.claude/skills/port-3d-models/SKILL.md:94`.

The offset is worked out for the unturned model, but `rotateY` is applied about the file's origin before the offset. `mr.json` held `{"station":{"src":"zup.glb","rotateY":90}}`. `./o models add station zup.glb --up z --models mr.json` kept `rotateY: 90` and wrote `"offset":[-0.6,0,0.4]`. `node rot.mjs` gives a centre of x -1.000, z -0.200; it should be 0, 0.

Fix: include any kept `rotateY` (and `rotation`) when working out the offset, and tell people who add it later to run `models add` again.

### 7. BUG (docs and message): some rc.8 proofs no longer verify, and nothing says why
`src/ai/proof.ts:29` (`PROOF_ENGINE = '1.0.0-rc.8'`), `:688`; `docs/proof.md:127-129`; CHANGELOG, Unreleased.

I built v1.0.0-rc.8, made proofs with it (3 seeds, 1800 s) and verified them on main:

- hold: line, crew-stations, divert, dock, loop, storage-aisle
- fail: amr-fleet, merge, spur-station, stations-along-line, goods-to-person, and div2.json (a plain divert)

The messages are "Proving the scenario again … gives different evidence" or "reference run … ended in a different state", which read like tampering. Main still calls itself rc.8, so the "written by engine X" note never shows. docs/proof.md says an earlier proof "still repeats its runs". The CHANGELOG excepts only a merge, a pick release or a fleet, but spur-station and div2 have only diverts.

Fix: give main its own engine or behaviour version, and add diverts to the CHANGELOG and docs.

### 8. BUG: a `ScenarioPool` run never settles after a replacement worker fails to start
`src/worker/pool.ts`, `fail()` and `spawn()` (`:159`).

`node seek.mjs`, with a fake one-worker pool whose second `create()` throws: the first run rejects with "worker error: crash"; the next `pool.run()` was still pending when I stopped waiting after 2 s, with pool size 0. By reading, nothing is left that could settle it.

Fix: in `run()`, try to spawn when there are no workers, and reject if that fails.

### 9. GAP: with two seeds, `compare` calls small count differences significant too often
`src/scenario/replicate.ts:213`. Two identical differences give sd 0, so the interval is "± 0" and gets a star.

`node aa.mjs`, the same model against itself with different luck, "rejects" count: 8.5% flagged at 2 seeds over 200 trials (nominal 5%), and all 17 had sd 0. 3 seeds 4.5%, 5 seeds 5.0%, 10 seeds 1.7% (60 trials).

Fix: do not star a difference whose sd is 0 at very small n, or say so in docs/statistics.md.

### 10. GAP: `assets inspect a.glb b.glb --json` is not valid JSON
`bin/openflow3d.mjs:930`. It prints one object after another; Python says "Extra data". `check --json` prints a list. Fix: print a list for several files.

### 11. GAP: a missing output folder is found only after the work is done
`run`, `build` and `size` do the whole run and then exit 1 with ENOENT. `prove` checks first. Fix: check first everywhere.

### 12. GAP: layout wiring is very slow when many lines start at one point
`src/scenario/layout.ts`. `node row.mjs`: 1,000 lines 0.4 s, 2,000 lines 2.8 s. An earlier run took 32 s at 4,000, and 8,000 did not finish in 120 s. An ordinary drawing of 20,000 lines took 0.5 s. Fix: cap or index the candidates at one point.

### 13. GAP (docs): the sample output in docs/sizing.md is stale
Docs: 301.5/h, 77%, seed 2 busy 95.11%. Actual: 306.7/h, 76%, 92.22%, plus the line "The model's checks passed with caveats: arrivals turned away."

### 14. NIT (docs): other stated figures are slightly off
- docs/from-simpy.md: "215 blocked … (148-224)"; actual 214, 147-223.
- docs/tutorial.md: "48-97 over seeds 1-3" turned away; actual 60-90.

### 15. NITS
- The schema requires `$schema` to be a string; the validator accepts anything.
- `{const:-3}` passes the schema and is refused by the validator.
- Library function names show in some CLI errors: "pairResults: …", "applyEquipment: …", "forecastTrucks: …", "maintenanceCalendar: …".
- `--debug` adds no stack trace for `forecast-trucks` (`bin/openflow3d.mjs:1160` calls `fail(e.message)`), though help says it does (`:175`). It works for `size`.

## Breaks no test noticed

1. **t table.** `src/scenario/replicate.ts:28`, `2.776, 2.571, 2.447` → `2.776, 2.371, 2.447` (95%, df 5, so six seeds). Not noticed by phase0, phase2, r2-tools, r3-tools, r4-tools, r5-tools, r7-tools-fix, r9-tools, sweep, batch, warmup, proof, operations-compare or try-changes. dist was stale then, so 20 of the tests in the first run and 2 in the second were skipped. (The first run also showed one failure from my own rc.8 copy in `_grade/`, unrelated.) Suggested test: compare the table with published values.
2. **Escaping `<` in a page's data.** `bin/build-scene.mjs:39`, removed `.replace(/</g, '\\u003c')`. Not noticed by build-scene, build-scene-models, cli, r3-tools (57 passed, none skipped, after a rebuild) or embed (4 passed). embed's name contains `</script>`, where escaping `>` alone already breaks up the tag. Suggested test: a name containing `</script ` with a space.
3. **Duplicate `--seeds` check in the CLI.** `bin/openflow3d.mjs:354`, `if (dup !== undefined) fail(` → `if (false) fail(`. Not noticed by cli, r2-, r3-, r4- or r5-tools (115 passed). Probably harmless: the library has its own check with a similar message, which r2-tools:323 would accept.

Near miss: changing the schema's `spacing` minimum from 0 to 1 was caught only because the published schema file differed. Regenerating that file would hide it; validate-schema did not notice the disagreement.

## Not settled

- **Does the API check notice a removed export?** I tried to remove `utilisationReport` from `src/core/index.ts` and `api-surface.mjs --check` still said it matches. I did not confirm that my edit changed the file, so this proves nothing either way.
- **Film build without `--budget`.** `build … --cinema … --assets … --plan --heat congestion` exited 1. I cut the output before the error line. Over the size budget is likely, as the same film with `--budget 12000` and without those two flags built.
- **Finding 2 on Linux or Windows.** Only macOS was tried.

## Not covered

- Anything needing a browser: how pages, heat maps, films and models look, the figures shown on screen, the page's controls, and proofs re-run in a page. I compared only the timeline's figures behind a page with a direct run.
- The full test suite, by instruction.
- `import-operations` and `plan-actual` as commands, `run --states` to a .json file, `import --ids`, stable ids on a second import, `build --strings`, and `assets optimize`.
- DXF from real CAD programs; only the repo's fixtures and generated drawings.
- My own forged proofs (edited figures with a new digest). I relied on the existing tests, which caught the breaks listed above.
- Installing the packed npm file in a fresh project; only the dry-run list and export paths.
- The engine, equipment, AI policies and MCP server, which belong to other graders.

## State of the worktree

My last `git status --short` showed only `?? _grade/`, and every break was restored. `dist/` was last built from unmodified source, but `src/core/index.ts` was rewritten and restored afterwards, so its file date is newer. Tests that check for a fresh build may skip until `npm run build` is run again. I know of no process of mine still running.
