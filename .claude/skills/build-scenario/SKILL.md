---
name: build-scenario
description: Write an openflow3d scenario JSON from a plain-language description of a plant (conveyors, stations, storage aisles, sorters, AMR/forklift fleets, docks, crews), check that it models what was described, and compare design variants fairly with seeds and confidence intervals. Use when someone describes a warehouse, line or distribution centre and wants it simulated, asks "what if" (more stations, faster conveyor, another policy), or wants throughput, utilisation or bottleneck figures they can trust.
---

# Build a scenario from a description, check it, compare variants

A scenario is JSON validated by `schema/scenario-v1.json` (print it with `node bin/openflow3d.mjs schema` or the
MCP tool `scenario_schema`). Node types: `source`, `track`, `station`, `workstation`, `sink`, `aisle`,
`sorter`, `fleet`, `crew`, `palletizer`, `depalletizer`, `dock`; plus `demand`, `failures` and `kpis`. Each type is
described in [docs/equipment.md](../../../docs/equipment.md). Units: metres, seconds, rates per hour,
positions `[x, y, z]` with y up, angles in degrees.

Most wrong answers from simulation are **silent**: the model runs and gives plausible numbers for a plant
that was not the one described. The procedure below exists to catch that.

## 1. Restate the plant

Before writing JSON, list: what arrives (load kind and size, rate or interval, distribution), every piece of
equipment with its capacity and time, how loads move between them (which conveyor feeds what, where they
merge or divert, how a load chooses), where they leave, the run length and warm-up, and which KPIs answer
the question. Ask the user for anything that changes the answer; write down every assumption you make.

## 2. Start from a cookbook pattern

[docs/cookbook/](../../../docs/cookbook/README.md) has small scenarios that each pass `openflow3d check`, with a page
saying when to use them: spur to a station, merge, divert, recirculating loop, storage aisle, AMR fleet, dock,
crew and stations, and **stations along a line** (the layout agents most often get wrong). Copy the closest
one and change ids, positions, rates and times.

Larger examples: `examples/scenarios/goods-to-person.json` (storage aisle, lifts, order release, pick
stations), `distribution-centre.json` (docks, depalletizer, sorter, palletizers, forklifts),
`fulfilment-centre.json` (several aisles, ten stations).

Rules the cookbook follows and descriptions often get wrong:

- **Tracks hand loads over only at their ends.** A station "10 m along a 40 m line" needs the line cut at
  10 m with a spur (or the station as an exit) there. Placing a station's `position` near a track connects
  nothing.
- **A load with no `dest` takes the first exit that is up, even when it is full.** To spread loads over
  parallel stations or lanes give them `dest` (a node id, or a list drawn at random per load); each junction
  then sends the load the way that leads there.
- Every load needs a way out: a `sink`, a truck, or equipment that consumes it.
- Station `processTime` and source `interval` take a number or a distribution:
  `{ "exp": mean }`, `{ "uniform": [a, b] }`, `{ "triangular": [min, mode, max] }`, `{ "normal": [mean, sd] }`,
  `{ "lognormal": [mean, sd] }` (of the value itself), `{ "choice": [[value, weight], ...] }`. Source `rate` is
  per hour (a number, or a daily profile of `[hour, per hour]` points).
- KPIs: `{ "name", "rate": "<counter>" }` (per hour), `"count"`, `"mean"`, `"utilisation": "<node id>"`. Sinks
  count `<id>.consumed`. `validate --strict` fails a KPI that reads a counter nothing records.

## 3. Write and validate

Write the file with `"$schema"` pointing at the schema, then:

```sh
node bin/openflow3d.mjs validate my.json --strict
```

Or MCP `validate_scenario`. Fix every problem (paths like `nodes[3].exits[0]` and "did you mean" hints).

## 4. Check that it models the description (the ladder)

Climb in order; do not report numbers until step d passes.

a. **Sanity checks:** `node bin/openflow3d.mjs check my.json` (or MCP `check_scenario`). Must say `pass`;
   `--strict` turns warnings into failures. It fails on unreachable destinations (naming the track) and broken
   conservation, and warns on overloaded parts, stations nothing reaches, stations fed more than 3 m from a
   track's end, dropped arrivals, a growing backlog, sinks nothing reaches and missing KPIs.
b. **Counters, not only KPIs:** `node bin/openflow3d.mjs run my.json --json` and read `counters`: `*.blocked`
   (a source or track could not hand over), `route.unreachable`, per-equipment counts. Every station you
   described should be working.
c. **Hand calculation:** for each station, offered load = arrivals per hour × process time (s) / 3600 /
   capacity. Above about 0.85 expect queues; above 1 it cannot keep up. Simulated utilisation should be close
   to offered load when nothing upstream limits it. If not, find out why before going on.
d. **Look at it:** `node .claude/skills/build-scenario/scripts/snapshot.mjs my.json -o look.png` (add `--plan`
   for a top view) and read the image: stations beside their spurs, nothing disconnected or overlapping.
e. **Bottleneck:** MCP `explain_bottleneck`, or the busiest parts that MCP `run_scenario` lists. Make sure it is a
   property of the plant, not of a modelling mistake (an unreachable route also makes "the bottleneck" busy).

## 5. Compare variants fairly

One run is one sample. Make each variant a copy of the base file with one change, then:

```sh
node bin/openflow3d.mjs compare base.json variant-a.json variant-b.json --seeds 1-10 --warmup 600 --duration 28800
```

Each variant is paired with the base on the same seeds; you get the mean difference ± 95% half-width and `*`
when the interval excludes 0. Report a difference as real only when it is marked; otherwise say "no
difference detected with 10 seeds" and add seeds (20-30) if it matters.

- Use a **warm-up** when the system starts empty (or full); see [docs/statistics.md](../../../docs/statistics.md).
- Variants that change only parameters (times, speeds, policies) pair tightly; structural changes (another
  station, another route) pair less tightly but are still valid.
- For many variants or a range: MCP `sweep_parameters` (decision variables with JSON paths such as
  `nodes[id=pack].capacity`), `capacity_sweep` (throughput against demand: the knee), `optimize` (CMA-ES); in
  code `pairedComparison`, `replicateScenario`, `evaluateBatch` ([docs/optimisation.md](../../../docs/optimisation.md)).

## 6. Validate the result and report

Before reporting: `validate --strict` passes, `openflow3d check` says `pass`, the snapshot looks like the
description, and every comparison quotes seeds, run length, warm-up and the interval. Report the assumptions
from step 1, the figures with their intervals, the bottleneck, and the scenario path. MCP results carry
`provenance` (engine version and scenario hash): quote it so anyone can rerun the figure.
