# Capacity curves for network planning

A network-planning tool decides which building handles how much volume, and
when. For that it needs each building's **capacity curve**: how much it can do
at each volume and staffing level, how fast, and at what cost per unit.
`openflow3d/network` makes that curve from a scenario (and its
[operations file](operations.md)) and writes it as a **facility capacity
file**, in JSON and CSV, that any tool can read. It also reads the tool's
**demand forecast** back and says, for each period, the fewest people that
meet the service level. It runs in Node and in the browser, with no DOM. It is
**experimental (v1.x)**: it may change in a minor release, with a note in the
changelog.

## A worked example

The [person-to-goods example](../examples/operations) is an invented site: a
crew of pickers walks five rack aisles with pick lists, and sends each order
down a conveyor to a packing station of two places. Its operations file offers
110 orders an hour.

```sh
npx openflow3d capacity examples/operations/person-to-goods.json \
  --operations examples/operations/person-to-goods-operations.json \
  --volumes 60,90,120,150,180 --levels 4,6,8,10,12 \
  --target-time 900 --duration 14400 --warmup 1800 --seeds 1-3 \
  --labour-cost 28 --fixed-cost 150 --currency EUR --workers 4 \
  -o curve.json --csv curve.csv
```

Each point is one volume (offered orders per hour) with one staffing level,
run over three seeds for four hours, the first half hour left out. An order
should be picked within 900 s, 95% of the time. The costs, 28 EUR per paid hour
and 150 EUR an hour for everything else, are **assumptions** made up for this
example: openflow3d does not know what labour costs, so these are inputs, and
the file marks them so. Part of what it prints:

```text
Person-to-goods picking: capacity over 3 seeds, 12600 s measured each; unit: order; service: 95% within 900 s
  option      volume/h  done/h  ± 95%  service  lead s  p95 s      busiest  labour h/h  cost/order EUR   ok
  pickers=4         60    61.4   12.3    98.2%     414    720  pickers 83%        4.00            4.28  ✓ *
  pickers=4         90    93.5    7.9    64.9%     758   1303  pickers 92%        4.00            2.80    ✗
  pickers=6         90    95.1   13.1    96.4%     428    858  pickers 85%        6.00            3.35  ✓ *
  pickers=6        120   126.6   18.4    85.0%     563   1147  pickers 91%        6.00            2.52    ✗
  pickers=8        120   127.7   19.5    98.7%     401    735  pickers 86%        8.00            2.94  ✓ *
  pickers=8        150   157.9   21.9    87.7%     511   1075  pickers 90%        8.00            2.37    ✗
  pickers=10       150   157.9   22.7    95.3%     403    879  pickers 86%       10.00            2.73  ✓ *
  pickers=10       180   187.0   23.0    91.4%     468   1021     pack 90%       10.00            2.30    ✗
  pickers=12       180   186.6   21.7    96.3%     391    766     pack 90%       12.00            2.61  ✓ *
  ✓ keeps up and meets service; * the fewest people that do at that volume
  pickers=4: knee 90 per hour, at most 103.1 done per hour; then bound by pickers
  pickers=10: knee 180 per hour, at most 187.0 done per hour; then bound by pack
```

How to read it:

- With four pickers the site keeps up to 90 orders an hour (the **knee**),
  but at 90 an hour only 65% of orders are picked within 15 minutes: it keeps
  up, but late. Keeping up and meeting service are both needed, and four
  pickers meet both only at 60 an hour.
- From ten pickers on, the **binding resource** at the top is the packing
  station, not the pickers: more pickers then add cost and little capacity.
- The rows marked `*` are the **envelope**: at each volume, the fewest people
  that keep up and meet service. Their cost per order falls from 4.28 EUR at
  60 an hour to 2.61 EUR at 180, as the fixed cost is spread wider.

Then a week's forecast, from [examples/network/forecast.csv](../examples/network/forecast.csv):

```sh
npx openflow3d plan-capacity examples/operations/person-to-goods.json \
  --operations examples/operations/person-to-goods-operations.json \
  --forecast examples/network/forecast.csv --curve curve.json
```

```text
Person-to-goods picking: staffing for 7 periods (service: 95% within 900 s)
  2027-W01 Mon: 1400 orders in 16 h (87.5/h) → pickers=6, 96.0 paid hours, cost 5088
  2027-W01 Thu: 2300 orders in 16 h (143.8/h) → pickers=10, 160.0 paid hours, cost 6880
  2027-W01 Fri: 2750 orders in 16 h (171.9/h) → pickers=12, 192.0 paid hours, cost 7776
  2027-W01 Sun: 0 orders in 8 h (0.0/h) → nobody (no volume: nobody is needed)
```

A period past the highest volume of the curve gets no option, and the command
exits with 1. The curve must be this site's: its `metadata` records the digests
of the scenario and operations file it was made from, and a curve made from
another one (or from an earlier version of this one) is refused, naming both
digests. Make it again, or give `--allow-mismatch` to use it anyway with a
warning. The curve above is in
[examples/network/person-to-goods-curve.json](../examples/network/person-to-goods-curve.json). The same run in code is
[examples/network/capacity-curve.mjs](../examples/network/capacity-curve.mjs),
and [examples/network/curve.html](../examples/network/curve.html) draws the
file it writes (serve the folder, or open a file in the page).

## In code

```ts run
import { capacityCurve, capacityCurveCsv, planCapacity, readCapacityCurve, readDemandForecast } from 'openflow3d/network';

// An invented site: orders queue on a belt for a packing desk with places for people.
const site = {
  version: 1 as const,
  name: 'Packing desk',
  dt: 1,
  nodes: [
    { type: 'source' as const, id: 'in', output: 'belt', interval: { exp: 40 } },
    { type: 'track' as const, id: 'belt', path: { start: [0, 0.8, 0] as [number, number, number], segments: [{ straight: 60 }] }, speed: 2, exits: ['desk'] },
    { type: 'station' as const, id: 'desk', position: [62, 0.8, 0] as [number, number, number], processTime: { exp: 60 }, output: 'out' },
    { type: 'sink' as const, id: 'out' },
  ],
};

const curve = await capacityCurve(site, {
  volumes: [60, 120, 180], // loads offered per hour
  staffing: { target: 'desk', levels: [1, 2, 3, 4] }, // people at the desk
  targetTime: 300, // seconds a load should take, door to door
  duration: 2 * 3600,
  warmup: 600,
  seeds: [1, 2],
  costs: { labourPerHour: 25, fixedPerHour: 40 }, // assumptions
});
console.log(curve.byVolume); // [{ volume: 60, option: 'desk=2' }, { volume: 120, option: 'desk=3' }, { volume: 180, option: 'desk=4' }]

const csv = capacityCurveCsv(curve); // or capacityCurveJson(curve)
const forecast = readDemandForecast('period,volume,hours\nMon,800,8\nTue,1300,8\n');
const plan = await planCapacity(site, forecast, { curve: readCapacityCurve(csv) });
console.log(plan.periods.map((p) => `${p.period}: ${p.option}`)); // [ 'Mon: desk=3', 'Tue: desk=4' ]
```

## `capacityCurve(site, options)`

`site` is a scenario, or `{ scenario, operations }`. Every staffing option is
run at every volume with every seed, so the grid has volumes × levels × shift
patterns × seeds runs: keep it small at first.

| Option | Meaning |
|---|---|
| `volumes` | Offered volumes per hour, in what the demand makes: orders for order streams, loads for sources. Required |
| `staffing.target` | A crew (its people, `size`) or a station (its places, `capacity`, one person each), or a list of them. Default: the scenario's only crew. A station worked by a crew, or a machine, can't be a target |
| `staffing.levels` | People to try: numbers with one target; with several, `{ id: people }` naming each |
| `shifts` | Shift patterns to try, `[{ name, shifts: [[start, end], …] }]` in seconds of the day: each replaces the staffed crews' shifts |
| `targetTime` | Seconds an order or load should be done within. Required |
| `serviceLevel` | The share within `targetTime` that meets service. Default 0.95 |
| `keepUp` | The share of the volume that must be done to keep up. Default 0.95 |
| `seeds`, `duration`, `warmup`, `streams`, `level` | As in [statistics](statistics.md): replications (default 1–3), run length, the start left out, random streams, the confidence level (default 0.95) |
| `demand` | The ids of the demand generators to scale (default all); the others stay as they are |
| `mix` | Shares of the volume by load kind or generator id (default: as the files have it) |
| `measure` | `{ leadTime, unit }`: the statistics that get one lead time per finished unit, and the unit's name. Default `orders.cycleTime` when there are orders, else every sink's `<sink>.timeInSystem` |
| `costs` | Inputs: `{ labourPerHour, fixedPerHour?, currency? }`; `labourPerHour` is one figure or one per target. Without it there are no cost figures |
| `run` | Run one replication: default in this thread; `curveWorkers(...).run` to use workers |

**Volume.** The demand generators are sources (by `rate` or `interval`), the
scenario's order streams and the operations file's orders at a `rate`. A volume
scales all of them together, in the proportions they have over the measured
window (or by `mix`), so a daily rate profile keeps its shape. Booked trucks,
docks and listed orders stay as they are.

The same scaling is yours to use: `demandGenerators(scenario, operations, from, to)`
lists the generators with their mean rate over (from, to], and
`scaleDemand(scenario, operations, generators, factors)` returns copies of both
files with each listed generator's volume multiplied by its factor (a `Map` from
generator id to a factor ≥ 0; ids not in it stay as they are):

```js
import { demandGenerators, scaleDemand } from 'openflow3d/network';
const gens = demandGenerators(scenario, operations, 0, 3600);
const busier = scaleDemand(scenario, operations, gens, new Map(gens.map((g) => [g.id, 1.2])));
// busier.scenario, busier.operations: 20% more of every demand
```

Each point (`curve.points`) has, over the seeds:

- `throughput`: units done per hour in the window, mean with its interval;
- `serviceLevel`: the share of units done within `targetTime`. Units still
  open at the end are not in it, so read it with `keepsUp`;
- `leadTime` and `leadTimeP95`: the mean and the 95th percentile of lead time;
- `utilisation` of every resource, `binding` (the busiest) and its share. A
  crew is busy over its people's paid hours, a station over its places;
- `labourHoursPerHour`: paid hours of the staffed people per hour, from their
  shifts (breaks included);
- with `costs`, `cost`: labour, fixed and total per hour, and `perUnit`, each
  run's cost over what it finished;
- `keepsUp`, `meetsService` and `feasible` (both).

`curve.options` gives each staffing option's `knee` (the highest volume it
keeps up with, as [`capacitySweep`](capacity.md) finds it, from the same
runs), its `capacity`, its `binding` resource just past the knee and
`maxFeasible`. `curve.byVolume` is the envelope: the feasible option with the
fewest people, then the lowest cost per unit. `curve.metadata` says how it was
made: the scenario and operations digests, seeds, engine version, the demand
it scaled, the staffing targets, the cost inputs (`source: "input"`) and the
assumptions in words.

Booked trucks and listed orders of the operations file have no rate, so they are not demand the curve scales: by
default they stay as they are at every volume. When the file has any, `metadata.bookings` counts them
(`{ trucks, orders, scaled }`) and an assumption says so. `scaleBookings: true` scales them too, by the volume over
the demand's own: each list is picked evenly to that length (at least one), so above 1 some come twice (named
`<name>~2`, at the same time, or `~3` and on when that name is taken) and below 1 some are left out; an order whose truck is left out goes on the first that
can take it. `planCapacity` takes the option as well.

Runs are deterministic: the same site and options give the same curve, in this
thread or on workers.

## The facility capacity file

`capacityCurveJson(curve)` and `capacityCurveCsv(curve)` write it; its JSON
Schema is [schema/capacity-curve-v1.json](../schema/capacity-curve-v1.json).
`readCapacityCurve(text)` reads either back and checks it against the schema,
listing every problem (`CapacityCurveError`).

The JSON is `{ capacityCurve: 1, metadata, rows, bands }`. The CSV has the
metadata first, one key a line as `# key: <JSON value>`, then a header and the
same rows (most tools skip `#` lines, pandas with `comment="#"`;
`capacityCurveCsv(curve, { metadata: false })` leaves them out, but then the
file can't be read back). One row per staffing option and volume:

| CSV column | Meaning |
|---|---|
| `option`, `staffing`, `shift`, `headcount` | The option: `pickers=4 @ one shift`, `pickers=4`, the shift pattern, people in all |
| `volume` | Offered units per hour |
| `throughput`, `throughput_low`, `throughput_high` | Units done per hour and its confidence interval |
| `service_level`, `service_level_low`, `service_level_high` | Share done within the target time |
| `lead_time_mean`, `lead_time_p95` | Seconds |
| `binding_resource`, `binding_utilisation` | The busiest resource and its busy share |
| `labour_hours_per_hour` | Paid hours of the staffed people per hour |
| `labour_cost_per_hour`, `fixed_cost_per_hour`, `cost_per_hour` | From the cost inputs; empty without them |
| `cost_per_unit`, `cost_per_unit_low`, `cost_per_unit_high` | Cost per unit done |
| `keeps_up`, `meets_service`, `feasible` | `true` or `false` |
| `envelope` | `true` on the row a network model reads at that volume |
| `knee`, `option_binding` | The option's knee and its binding resource |

**In a network model.** Take the `envelope` rows: in order of volume, they are
a piecewise-linear curve of capacity and cost per unit against volume, and
`bands` gives them as `(volumeFrom, volumeTo]` with the option, the cost per
unit at both ends and the labour hours. The largest `volumeTo` is the most the
building can take at that service level, within the volumes tried. A volume
between two rows is served by the option of the row above it.

## Forecasts back

`readDemandForecast(text, { hours })` reads a forecast as CSV or JSON:

- CSV: a period column (`period`, `date`, `week`, `day`, `month`), a volume
  column (`volume`, `units`, `orders`, `loads`, `quantity`), an optional
  `hours` column (operating hours of the period; else the `hours` option), and
  optional `mix:<kind>` columns: whole numbers are counts (made into shares),
  fractions are shares and must add up to 1, as in JSON. Comma,
  semicolon or tab; "9,000" is read as 9000 inside quotes.
- JSON: `{ periods: [{ period, volume, hours?, mix? }] }`, or the list alone.

Every problem is listed with its line (`ForecastError`): a volume that isn't a
number or is negative, no hours, a period given twice, a mix that doesn't add
up to 1.

`forecastArrivals(site, period)` gives the site's files with the arrivals of
one period: the volume per operating hour, shared by its mix. Run or compare
them as any other.

`planCapacity(site, forecast, { curve })` picks, for each period, the option
with the fewest people (then the lowest cost per unit) that is feasible at the
lowest volume of the curve at or above the period's volume per hour, which is
on the safe side. Each period has its `option`, `headcount`, `labourHours` and
`cost` over its hours, or a `note`: past the curve, nothing feasible, or a mix
unlike the curve's. A `curve` must have been made from `site`: when the
scenario or operations digest in its `metadata` differs from the site's, the
plan is refused, naming both digests; `allowMismatch: true` uses it anyway and
lists the difference in `plan.warnings`. Without `curve`, it runs one at the
forecast's volumes with the other options (`staffing` and `targetTime` are then
needed).
`capacityPlanCsv(plan)` writes it as CSV.

## Workers

The runs of a curve are independent, so they can go on workers:

<!-- ts-prelude
import type { CapacityCurveOptions, CurveSite } from 'openflow3d/network';
declare const site: CurveSite;
declare const options: Omit<CapacityCurveOptions, 'run'>;
-->

```ts
import { capacityCurve, curveWorkers } from 'openflow3d/network';
import { nodeWorker } from 'openflow3d/worker';

// In Node: the worker script ships as openflow3d/network/worker.
const pool = curveWorkers(nodeWorker(new URL(import.meta.resolve('openflow3d/network/worker'))), 4);
// In a browser: a module worker whose script imports 'openflow3d/network/worker'.
const curve = await capacityCurve(site, { ...options, run: pool.run });
pool.close();
```

`openflow3d capacity --workers 4` does this. The curve is the same either way.
For a scenario with stacker cranes, cube-grid storage or tugger trains, use
`openflow3d/network/worker-extra` as the worker script (the command line
always does): it registers `openflow3d/equipment-extra` first.

## Command line and MCP

- `openflow3d capacity <scenario.json> [--operations ops.json] --volumes … --levels … --target-time s`
  with `--staff`, `--shifts shifts.json` (as `shifts` above), `--service-level`,
  `--seeds`, `--duration`, `--warmup`, `--labour-cost`, `--fixed-cost`,
  `--currency`, `--workers`, `-o curve.json`, `--csv curve.csv`, `--json`.
  Several targets: `--staff pickers,pack --levels "pickers=4+pack=2,pickers=6+pack=3"`.
- `openflow3d plan-capacity <scenario.json> [--operations ops.json] --forecast forecast.csv`
  with `--curve curve.json|csv` (or the options of `capacity`, to make one),
  `--allow-mismatch` (use a curve made from another scenario or operations
  file, with a warning), `--hours`, `--csv plan.csv`, `--json`.
- The MCP tool `capacity_curve` (see [AI assistants](ai.md)) returns the rows,
  options, envelope, bands and metadata.

## What it does not do

- Labour hours count the staffed crews and stations only. Put other people,
  rent and power in `fixedPerHour` (or take power from [energy](energy.md)).
- Paid hours are shift hours. Time away (`away` in the operations file) is not
  taken off, and a shift pattern replaces people's own hours.
- Service level counts units done in the window; a unit that never finishes is
  not counted as late, so a point that does not keep up is not feasible
  whatever its service level.
- A forecast period's mix that differs from the curve's is noted, not re-run:
  make a curve with that `mix` to be sure.
