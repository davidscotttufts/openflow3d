# Live data: event logs, fitting, calibration and shadow mode

`openflow3d/data` connects a model to a real system. It can:

- export event logs for process-mining tools;
- read real logs and fit distributions to them;
- calibrate the whole model against observed KPIs;
- start a run from the system's current state;
- watch live counters against a forecast and raise an alarm when they drift
  apart.

<!-- ts-prelude
import type { ScenarioSpec } from 'openflow3d';
import { calibrate, durations, fitDistribution, forecast, ShadowTwin, type DriftAlarm, type LogEvent, type ObservedState } from 'openflow3d/data';
declare const scenario: ScenarioSpec;
declare const log: LogEvent[];
declare const state: ObservedState;
declare const liveCount: number;
declare function notify(alarm: DriftAlarm): void;
-->

```ts
import { eventLog, toOcel, toXes, readEventLog, fitDistribution, calibrate, startFromState, forecast, ShadowTwin } from 'openflow3d/data';
```

## Event logs out

Create the simulation with `recordHistory: true`. `eventLog(sim)` then lists
every load event with its time, load, kind, place and event name. Two exports:

- **`toOcel(events, { start })`** writes OCEL 2.0 JSON, the object-centric
  standard. Each load is an object of its kind, each piece of equipment is an
  object of type `equipment`, and every event is linked to both.
- **`toXes(events)`** writes XES (IEEE 1849). Each load is one trace, and each
  event has `concept:name`, `org:resource` and `time:timestamp`. Values are
  escaped for XML; characters XML 1.0 cannot hold at all (control characters
  other than tab, newline and carriage return) become U+FFFD, so the file
  always parses.

Both take only `start` (an ISO date or a `Date`, the wall-clock time of
simulated time 0; default 2026-01-01T00:00:00Z); another option throws naming
it.

PM4Py reads both files, with the right event, object and case counts. PM4Py
is AGPL, so exchange files with it rather than bundling it.

## Where loads went

`flowSankey(log)` turns an event log (or a run) into the boxes and links of a Sankey diagram, by piece of equipment, kind of equipment or zone; `sankeyLayout` places them and `<FlowSankey>` (`openflow3d/react`) draws them. See [Where loads went](sankey.md).

## Logs in, and fitting

`readEventLog(text)` reads CSV, OCEL 2.0 JSON or OCEL 1.0 JSON (`jsonocel`, with
`"ocel:events"` and `"ocel:objects"` keyed by id; it has no qualifiers, so each
event's load is its first related object that is not of type `equipment`).
JSON is read as OCEL 2.0 when
it has at least one of `objectTypes`, `eventTypes`, `objects` and `events`,
each a list; each may be left out (so `{"objects": [], "events": []}` is an
empty log), and any other JSON, such as `{"a": 1}`, throws. For CSV, column names such
as `case`, `activity`, `timestamp` and `resource` are recognised, and the
separator can be a comma, semicolon or tab (read from the header line). A
specific name wins over a generic one (`case` over `id` for the load, `kind`
over `type`), but two columns that could each be one field, such as `time`
and `timestamp`, or `resource` and `station`, are an error naming both, not a
silent choice of the first. Say which to read with
`readEventLog(text, { columns: { t: 'timestamp' } })`; `columns` also names
columns the reader does not know (`{ load: 'Order', event: 'Step', t: 'When' }`),
by header, case ignored, for any of `t`, `load`, `kind`, `at` and `event`;
naming one column for two fields is an error.
Timestamps are either all seconds (`12`, `0.5`, `1e3`) or all dates; a mix is
an error. A date without a time zone (`2026-03-08 01:30:00`) is read as UTC,
whatever the zone of the machine, so the time between two events is the same
everywhere. A log written in local time across a change to summer time needs
the zone on each time (`+01:00`) for the true durations. The same holds for
OCEL `time`. Slash dates are read month-first (`05/01/2026` is 5 January in
the US form) unless a date in the column has a first number over 12
(`19/01/2026`): then the whole column is day-first, and a column with both
kinds is an error. Dates, seconds of 10⁹ or more (Unix epoch seconds) and
numbers of 10¹² or more (Unix epoch milliseconds) are turned into seconds from
the earliest event; smaller seconds are kept as they are, so a simulated log
keeps its own clock. A column that mixes these kinds of number (`5` and
`1767225605`) is an error naming a line of each. OCEL `time` is a date: a
plain number there (`12`, `"1767225600"`) is an error, whatever its size. A short row, an unclosed quote or a
timestamp too large to be a time (`1e400`) throws with its line number. In
OCEL, an event without a `type` or with a relationship that is not
`{ objectId, qualifier }` (two strings) throws naming the event. Where an event
happened is its relationship qualified `"at"`, and its load the one qualified
`"load"`, as `toOcel` writes them; a log without those qualifiers falls back to
the object types (`"equipment"` for where, any other for the load). So a load
kind named `equipment` survives a round trip. `toOcel` and `toXes` throw naming
the event when a time is too large to be a date. Two helpers then pull samples out of the
events:

- `interarrivals(events, { at, event })`: the time between successive
  matching events.
- `durations(events, from, to)`: per load, the time from one event to the
  next matching one, for example process times.

A match takes only `at` and `event` (strings; leave one out to match any).
Any other key throws naming it, with "did you mean" (`{ att: 'srv' }` would
otherwise match every event and return wrong samples).

`fitDistribution(samples)` tries five families and ranks them by AIC:
exponential, normal, lognormal, uniform and triangular. Each comes with a
Kolmogorov–Smirnov test, scored with the parameters it reports. The uniform
spans the sample widened by one spacing at each end. The triangular's ends are
widened further, by the gap where its CDF is 1/(n + 1) (at least one spacing),
because its density falls to 0 at the ends; its mode comes from the mean. `warnings`
says when there are too few samples (under 20) to trust the ranking, and when
5% or more of them are exactly 0 (events logged together in one batch: no
family has a mass at 0, so fit the gaps over 0 and model the batch size
separately). The KS
p-value is optimistic, because the parameters come from the same data. Every candidate
is a `dist` a scenario accepts (the triangular's mode is kept within its own
range, and a candidate that would not validate is left out), so the winning
`dist` can go straight into a scenario file. Parameters are rounded to four
decimals, or to four significant figures below 0.1, so samples of any scale
keep their fit (samples of about 4e-5 used to fit as `{ exp: 0 }`):

```ts run
import { runScenario } from 'openflow3d';
import { durations, eventLog, fitDistribution } from 'openflow3d/data';

// An invented station whose real process time is exponential with a mean of 150 s.
const { sim } = runScenario({
  version: 1,
  nodes: [
    { type: 'source', id: 'in', output: 'pick1', interval: { exp: 200 } },
    { type: 'station', id: 'pick1', position: [0, 0.8, 0], processTime: { exp: 150 }, capacity: 4, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
}, { seed: 1, duration: 8 * 3600, recordHistory: true });
const log = eventLog(sim);

const service = fitDistribution(durations(log, { at: 'pick1', event: 'enter' }, { at: 'pick1', event: 'processed' }));
console.log(service.dist, service.n, 'samples'); // { exp: 154.8082 } 155 samples
```

`fitDistribution(samples, { families })` tries the families you name instead,
from `FIT_FAMILIES`: the five above and gamma, Weibull, beta, Erlang and
empirical ([distributions](distributions.md)); `families: 'all'` tries every
one. Without `families` the result is the same as before.

- Gamma: maximum likelihood. Its shape solves ln k − ψ(k) = ln(mean) −
  mean(ln x), by Newton's method from Minka's approximation; scale = mean / k.
- Weibull: maximum likelihood. Its shape by Newton's method on the
  likelihood equation, then the scale from the shape.
- Erlang: the gamma's shape rounded down and up (at least 1), whichever has
  the higher likelihood, with the sample mean.
- Beta: method of moments, over the same widened range as the uniform (its
  min clamped at 0 for samples ≥ 0).
- Empirical: the samples themselves, sorted, with `smooth: true`. It has no
  likelihood to compare with the others (it is the data), so its AIC is
  `Infinity` and it ranks last; compare it by its KS statistic, and choose it
  yourself when no family fits.

Gamma, Weibull and Erlang need every sample above 0 and are left out
otherwise; when none of the families asked for can fit, it is an error that
says why. An unknown family or option is an error too.

[Fitting real data](real-data.md) runs these tools on published logs and
reports what fitted and what did not.

## Whole-system calibration

Fitting each step separately can still get the whole system wrong. Published
cases fitted each step to within a few percent yet missed throughput by
hundreds of percent. `calibrate` fits the whole model instead. It searches
decision variables (see [optimisation](optimisation.md)) until the scenario's
KPIs match the observed ones. It reports the error on the seeds used for
fitting and on separate holdout seeds:

```ts
const r = calibrate(scenario, [{ name: 'interval', path: 'nodes[id=in].interval.exp', min: 30, max: 150 }], [{ kpi: 'Served / h', observed: 59.6 }]);
r.values; r.targets; // fitted values; observed vs simulated, with holdout error
```

Options are `seeds` (default 1–3), `holdoutSeeds` (default 101–103),
`duration`, `budget` (runs, default 300) and `seed` (the optimiser's). A
misspelt option or target key is an error, and so are a seed listed twice and
holdout seeds that are also fit seeds (the holdout error would then not test
anything new).

In a test, the scenario held a 100 s inter-arrival time and the variable's
range was 30–150 s; the search starts from the middle of each range (90 s
here), not from the scenario's own value. It recovered the true 60 s to within 8%. The holdout error stayed under 5%.

`r.spread` shows how tightly the targets pin each variable down. It gives the
range of each variable over the best tenth of the candidates tried (at least
5, or all of them when fewer were tried; `r.spread.candidates` says how many). A wide range means several values fit about as well. In that case, add a
target that tells them apart.

In a two-variable test, the targets were throughput and time in system, on 3
servers at 56% busy. Calibration recovered the inter-arrival time (true 60 s)
to within 10% and the process time (true 100 s) to within 15%. Both spreads
were under 25% of the true value. On the same system at 83% busy, time in
system was too noisy over 3 seeds × 8 h, and the fit missed. Calibrate on
quiet KPIs, or use more seeds and longer runs.

## Starting from the current state

`startFromState(scenario, state)` builds the scenario, then sets it to what
the real system looks like now, ready to answer "what happens in the next
hour?". The state can include:

- loads in storage aisles, optionally in given slots;
- loads on conveyors, at a distance along each track;
- where each vehicle is (an idle vehicle at a waypoint);
- which parts are down.

Each id must name the right kind of node (a storage aisle, track or fleet), and
each `s` must be a finite distance within its track, and each `slot` a whole
slot index within its aisle; otherwise it throws naming the id and the field. A
load takes `id`, `kind`, `dest`, `length`, `width`, `height` and `data` (plus
`slot` or `s`), a vehicle `index` and `at`; any other key (a typo such as
`dset`) is an error rather than a load with defaults. The options take only
`seed`: a misspelt one (`{ sed: 1 }`) is an error too.

Two new methods do the placing: `Track.place` and `Fleet.placeVehicle`. In a
test, eight runs were rebuilt from snapshots of a running queue. Their output
over the next half hour was within 12% of the continuous runs.

## Shadow mode

`forecast(scenario, state, { horizon, every })` replicates the run forward
from the state. For each window it records the expected growth of each
counter and its spread.

`ShadowTwin` then compares live counters with the forecast, one window at a
time. It runs a two-sided CUSUM on the standardised gap. When output runs
persistently below the forecast (a stoppage) or above it, it raises an alarm.

```ts
const twin = new ShadowTwin(forecast(scenario, state, { horizon: 4 * 3600, every: 600 }));
// every 10 minutes:
for (const alarm of twin.observe({ 'out.consumed': liveCount })) notify(alarm);
```

Results on a test queue with 10-minute windows and the default settings
(`test/phase5.test.ts`, "shadow mode"):

- one false alarm in 160 healthy six-hour runs (seeds 1–40, 101–140, 301–340
  and 1001–1040; the alarm was on seed 1021);
- every stoppage caught within 30 minutes, but mostly only at the limit: in 78
  of 80 runs the alarm came at exactly 30 minutes (the third window after it),
  in the other two at 20.

Shorter windows catch stoppages sooner, at the cost of more noise. `every`
must be positive and `horizon` at least one window, or `forecast` throws.

By default the forecast covers every sink's `.consumed` and every counter a
KPI reads (`count` or `rate`), so a plant whose output leaves through docks or
palletizers is watched too. Give `counters` to choose. A counter nothing in the
scenario records is an error with a suggestion (`"out.consumd", which nothing
records (did you mean "out.consumed"?)`), as is an unknown option. In the same
way, `observe` and the twin's `start` values refuse a name that is not one of
the forecast's counters: a misspelt name would otherwise never be compared,
and the twin would never alarm.

## Training data: trajectories and fault labels

- **`TrajectoryRecorder(sim, every)`** samples every vehicle and person at a
  fixed interval: position, heading, state and the load carried. Use it to
  train learned fleet and traffic models.
- **`faultIntervals(sim)`** lists when each part was down, from the failure
  log.
- **`labelFaults(events, intervals)`** marks each event with the faults
  active at its time, and whether its own equipment was down. An interval
  that ends before it starts (`to < from`) throws naming it. Use it to train
  models that detect or diagnose faults from event streams.

Exporting both for a training pipeline (CSV for trajectories, JSON Lines for
labelled events):

```ts
import { writeFileSync } from 'node:fs';
import { Simulation, buildScenario } from 'openflow3d';
import { TrajectoryRecorder, eventLog, faultIntervals, labelFaults } from 'openflow3d/data';

const sim = new Simulation({ seed: 1, recordHistory: true });
buildScenario(sim, scenario);
const rec = new TrajectoryRecorder(sim, 1);
sim.run(3600);

const cols = ['t', 'agent', 'kind', 'x', 'y', 'z', 'yaw', 'state', 'load'] as const;
writeFileSync('trajectories.csv', [cols.join(','), ...rec.points.map((p) => cols.map((c) => p[c] ?? '').join(','))].join('\n') + '\n');

const labelled = labelFaults(eventLog(sim), faultIntervals(sim));
writeFileSync('events.jsonl', labelled.map((e) => JSON.stringify(e)).join('\n') + '\n');
```
