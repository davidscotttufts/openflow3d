# Fitting real data

The fitting and calibration tools in `openflow3d/data` ([live data](data.md))
are tested on simulated logs. This page runs them on a published real event
log. It reports which distributions fitted, how well calibration recovered a
parameter, and what the library could not handle. No data is in the
repository. To reproduce the results, download the data yourself (see
[Reproducing](#reproducing)).

| Dataset | Licence | Status |
|---|---|---|
| BPI Challenge 2019, OCEL version: purchase-to-pay event log, 1.6 M events | CC BY 4.0 | Studied below |
| Order picking in a footwear manufacturer's warehouse: picking waves and customer orders | CC BY 4.0 | Studied below |
| Port of Barcelona open data: truck access times at a container terminal | CC BY-SA 4.0 (to be confirmed) | Not yet: the portal refused automated requests |

The pending dataset has its own section at the end.

## BPI Challenge 2019

This is the purchase-order handling of a multinational company, anonymised and
published for the 2019 Business Process Intelligence Challenge. It covers
251,734 purchase-order items (the cases) in 76,349 purchase orders, with
1,595,923 events of 42 activities. The version used here is the OCEL
(object-centric) conversion published on 4TU.ResearchData. It is a 68 MB zip
holding one 1.5 GB OCEL 1.0 JSON file.

### Reading it

Two things stopped `readEventLog` from reading the file as published:

- **The format.** The file is OCEL 1.0 (`jsonocel`): `"ocel:events"` and
  `"ocel:objects"` are maps keyed by id. `readEventLog` read only OCEL 2.0, so
  it said the file was not OCEL. **Fixed**: OCEL 1.0 is read too (test:
  `test/real-data.test.ts`). OCEL 1.0 has no qualifiers, so each event's load
  is its first related object that is not `equipment`. In this log that is the
  vendor or the purchase order, not the item. You cannot choose the object type
  that makes a case (see [open problems](#open-problems)).
- **The size.** 1.5 GB is more than Node can hold as one string (about 512 M
  characters), and `readEventLog` takes a string. **Not fixed** (see open
  problems).

`scripts/real-data/ocel1-to-csv.mjs` works around both. It streams the file
line by line into a CSV with one row per event: case (the item id), activity,
timestamp and resource. It also writes a 20,000-event OCEL 1.0 sample.
`readEventLog` then reads the 110 MB CSV, all 1,595,923 rows, in about 3 s.
That takes about 2 GB of heap, roughly 1.3 kB per event. The library read the
sample with the new OCEL 1.0 support.

The study keeps only events dated in 2018: 1,550,468 of them. The log also has
events dated from 1948 onwards. `readEventLog` counts time from the earliest
event, so a log read whole spans 26,372 days. The timestamps have no time zone,
so they are read as UTC, and the hours of day below are the log's own clock
readings.

### Distributions fitted

`interarrivals` and `durations` produced the samples, and `fitDistribution`
fitted them. Each KS value is the Kolmogorov–Smirnov statistic D of that
family, the largest gap between the data's CDF and the fitted one; smaller is
better. The first family listed won on AIC. Every KS p-value was 0: with 10⁴ to
10⁵ samples the test rejects every family, so the table compares D instead.

| Sample | n | Mean | SD | Best on AIC | KS D per family |
|---|---|---|---|---|---|
| Item creation inter-arrival (s) | 251,351 | 125.4 | 1,928 | `{ exp: 125.4 }` | exp 0.785 · normal 0.474 · triangular 0.978 · uniform 0.984 |
| Purchase-order inter-arrival (s) | 76,315 | 413 | 3,612 | `{ exp: 413.0 }` | exp 0.460 · normal 0.454 · triangular 0.958 · uniform 0.967 |
| Purchase-order inter-arrival, gaps of 0 dropped (s) | 51,403 | 613 | 4,387 | `{ lognormal: [296.8, 472.2] }` | lognormal 0.195 · exp 0.427 · normal 0.450 · … |
| The same, weekdays 08:00–18:00 only (s) | 39,623 | 213 | 388 | `{ lognormal: [192.5, 198.3] }` | lognormal 0.237 · exp 0.246 · normal 0.347 · … |
| Create item → Record Goods Receipt (days) | 226,853 | 14.9 | 17.9 | `{ exp: 14.91 }` | exp 0.054 · normal 0.202 · triangular 0.722 · uniform 0.814 |
| Record Goods Receipt → Record Invoice Receipt (days) | 189,658 | 19.9 | 27.2 | `{ exp: 19.86 }` | exp 0.113 · normal 0.232 · … (lognormal 0.066 with the 4 zeros dropped) |
| Record Invoice Receipt → Clear Invoice (days) | 172,039 | 45.9 | 31.5 | `{ exp: 45.88 }` | exp 0.143 · **normal 0.111** · triangular 0.300 · uniform 0.529 |
| Create item → Clear Invoice (days) | 166,983 | 79.0 | 36.1 | `{ normal: [79.0, 36.1] }` | normal 0.057 · lognormal 0.071 · exp 0.271 · … |

What this shows:

- **Batches of events.** Items of one purchase order are created at the same
  minute, so 79% of the item inter-arrival times are exactly 0, as are 33% of
  the order inter-arrival times. The exponential still wins on AIC, but with
  D = 0.79 it does not describe the data at all. **Fixed**: `fitDistribution`
  now warns when 5% or more of the samples are 0. Fit the gaps over 0, as the
  third row does, and model the batch size separately.
- **Arrivals vary by hour.** Orders are created mostly between 07:00 and
  16:00. Over the whole day the gaps fit a lognormal (D = 0.20). Within
  weekday working hours the lognormal and the exponential are close (D = 0.24
  and 0.25), which suggests a Poisson process whose rate changes by hour. A
  scenario needs a timetable of rates to say that.
- **AIC and KS can disagree.** Two waiting times (Goods Receipt → Invoice
  Receipt, and Invoice Receipt → Clear Invoice) have a lower D for another
  family than for the AIC winner. `fitDistribution` ranks by AIC only, and
  `candidates` gives every family's D, so check both.
- **One zero removes the lognormal.** The lognormal is tried only when every
  sample is positive. The 4 zero durations among 189,658 (events at the same
  minute) took it out of the second waiting time. With them dropped it has the
  lowest D (0.066). Drop the zeros, or add a tiny offset, before fitting
  durations measured to the minute.
- **The families are too few for these tails.** The waiting times have long
  right tails. Gamma and Weibull would probably fit them better. When this
  study was run, `fitDistribution` did not try them because scenarios could not
  express them; both are now scenario distributions, and
  `fitDistribution(samples, { families: 'all' })` tries them along with beta,
  Erlang and the empirical distribution (the default is still the original
  five).

### Calibration

The model is one step, invoice clearing. Invoices arrive at the rate fitted
above (one every 0.125 h). The step itself is an infinite-server delay with an
exponential clearing time. That time is the variable to recover. The observed
mean, Record Invoice Receipt → Clear Invoice, is 1,101 h (45.9 days). Two
modelling choices keep the run cheap:

- one simulated second stands for one hour;
- the arrivals are thinned to 1 in 20, which leaves the time in system of an
  infinite-server step unchanged.

`calibrate` searched 275–1,927 h, starting from the middle (1,101 h), with a
budget of 90 runs (30 candidates × 3 seeds). It was run in two ways:

- **Recovery:** the target was the model's own mean time in system at the true
  clearing time, simulated with other seeds.
- **Real:** the target was the observed 1,101 h.

| Run length | Target | Target value (h) | Fitted clearing time (h) | Error on the fit seeds | Error on the holdout seeds | Spread (best tenth) |
|---|---|---|---|---|---|---|
| 120 days | Recovery (truth 1,101 h) | 625 | 1,071 (−2.7%) | −1.0% | −4.7% | 1,071–1,210 |
| 120 days | Real | 1,101 | 1,926 (at the range's top) | −32% | −32% | 1,926–1,927 |
| 1,000 days | Recovery (truth 1,101 h) | 1,041 | 1,090 (−1.0%) | −1.1% | −0.6% | 1,071–1,177 |
| 1,000 days | Real | 1,101 | 1,189 | +1.5% | +2.1% | 1,088–1,226 |

The search recovered the true clearing time to within 3% from the model's own
output, even in the short run, and the holdout error stayed under 5%.

Against the real target, however, the short run failed:

- **Short runs underestimate time in system.** A run of 120 days, only 2.6
  times the mean time in system, starts empty and counts only invoices that
  finished. Long cases are cut off, so the simulated mean comes out low: 625 h
  for a true 1,101 h. Calibration then pushes the variable to the top of its
  range and still misses by 32%.
- **Longer runs shrink the bias but do not remove it.** At 1,000 days the bias
  is down to 5%, and calibration fits the target within 2%. To do that it sets
  the clearing time 8% above the true mean.
- **What to do.** Run for many times the time in system, or measure after a
  warm-up. `calibrate` cannot do the second yet (see open problems).

Run times: each 1,000-day calibration took about 20 s and each 120-day one
about 2 s, on a shared laptop at low priority.

### Open problems

These are larger than a fix in passing. Each needs a new option or function,
and the API is frozen until 1.0.

1. **No way to choose the case object in OCEL.** `readEventLog` takes the first
   related object that is not equipment as the load. Object-centric logs need
   an option to name the object type that makes a case (here `POItem`), or one
   to list events per object type.
2. **Files over about 512 MB cannot be read.** `readEventLog` takes a string. A
   streaming reader, such as `readEventLogFile(path)` in Node or one that takes
   chunks, would read published logs as they are. Memory is a related cost:
   about 1.3 kB per event read.
3. **The log's start date is lost.** Times are seconds from the earliest
   event, and that date is not returned. With it, a caller could filter by date
   or hour of day without parsing the file again. There is also no warning for
   outlying dates: one event from 1948 sets time 0 for the whole log.
4. **`calibrate` has no warm-up.** Time-in-system KPIs from short runs are
   biased low, as the table shows. `proveScenario` already has a `warmup`
   option; `calibrate` (and `optimize`) need one as well. A warning when the
   run is shorter than a few times the KPI would also help.
5. **More families.** Gamma and Weibull. **Added**: scenarios take gamma,
   Weibull, beta, Erlang and empirical distributions (docs/distributions.md),
   and `fitDistribution` tries them with `families: 'all'`. Still open: a
   choice between AIC and KS for the ranking.
6. **XES in.** `toXes` writes XES, but `readEventLog` cannot read it. The
   original BPI Challenge 2019 file is XES (729 MB).

## Footwear warehouse picking

This is a Mendeley Data record of person-to-goods picking in the warehouse of a
footwear manufacturer, about ten months of 2023 (DOI 10.17632/pf2w725pw3.1,
CC BY 4.0). The record also holds drawings, PDFs and a notebook; only the CSV
files and the README were used. Every figure below is derived; no row of the
data is in the repository.

### What the data is

| File | A row is | Rows |
|---|---|---:|
| `Customer_Order.csv` | an order line: customer, order, item (reference and size), units, creation time, wave and operator | 122,370 |
| `Picking_Wave.csv` | one unit to pick: wave, item, the location it was picked from, operator | 215,192 |
| `Storage_Location.csv` | a storage location with x, y and level | 2,292 |
| `Support_Points_Navigation.csv` | points on the cross-aisles, for routing | 44 |
| `Class_Based_Storage.csv`, `Dedicated_Storage.csv`, `Hybrid_Storage.csv`, `Random_Storage.csv` | a location under one storage strategy, with its 18 slots (item and size each) | 2,292–2,341 |

What it holds and what it does not:

- **Times are creation times only, to the minute.** There are 32,634 orders on
  178 days (5 January to 19 October 2023), but only 768 distinct times: orders
  are created in a few bulk runs a day. Waves inherit their orders' time.
- **No picking times at all.** There is no start or end for a wave, a pick or a
  shift. So wave durations, pick times and picker throughput cannot be
  measured, only bounded (see [calibration](#a-bound-on-picking-speed)).
- **A wave is one picker's cart.** 9,707 waves, each with one operator (24
  operators). 61% hold exactly 24 units, and 89% hold 24 or fewer; orders are
  split over waves when they do not fit (4,024 orders are in more than one).
- **Locations.** 191,583 of the 215,192 units (89%) were picked at a location
  listed in `Storage_Location.csv`. 22,979 were picked at `RC-01`, named like
  the cross-aisle points, but the navigation file lists only `RC-08` to
  `RC-17` on that side, so it has no position; 630 more are at other unlisted
  codes. Those units are left out of the walking figures.
- **Units.** The README gives the coordinates in metres, but they run to 1,440
  and the bays are 16 apart. Read as decimetres, the hall is 150 × 62 m with
  1.6 m bays, which is plausible; that reading is an assumption.
- **Small oddities.** 33 order lines have 0 units. Sizes are written two ways
  (`10.5` in one file, `105` in another).

### Reading it

`readEventLog` read one "created" event per order from the order file's own
times (`19/10/2023 07:18`). That showed a silent error:

- **Day-first dates were read month-first.** `05/01/2023` became 1 May and
  `06/01/2023` 1 June; a date such as `19/01/2023` was an error. **Fixed**: when
  a date in the column can only be day-first (a first number over 12), the
  whole column is read day-first; a column with both kinds is an error naming
  the two lines; a column where every date fits either way is still read
  month-first, as before (tests: `test/real-data.test.ts`).
- The column names (`creationDate`, `orderNumber`) are not among those
  `readEventLog` knows, so the script writes a small CSV with `case`,
  `activity`, `timestamp` and `resource` first. A way to name the columns would
  avoid that (see [open problems](#open-problems-1)).

### Distributions fitted

As for BPIC19, the first family won on AIC and D is the KS statistic of each
family (smaller is better).

| Sample | n | Mean | SD | Best on AIC | KS D per family |
|---|---:|---:|---:|---|---|
| Order inter-arrival (s) | 32,633 | 760 | 11,960 | `{ exp: 759.8 }` | exp 0.976 · normal 0.512 · triangular 0.99 · uniform 0.99 |
| Order inter-arrival, gaps of 0 dropped (s) | 767 | 32,330 | 71,250 | `{ lognormal: [160314, 31778074] }` | lognormal 0.321 · normal 0.325 · exp 0.601 · … |
| Gap between release runs on one day (min) | 114 | 236 | 117 | `{ normal: [235.7, 117.0] }` | normal 0.085 · lognormal 0.179 · triangular 0.218 · exp 0.306 · uniform 0.423 |
| Orders per release run | 292 | 112 | 100 | `{ exp: 111.8 }` | exp 0.116 · normal 0.142 · lognormal 0.180 · … |
| Lines per order | 32,634 | 3.75 | 10.1 | `{ lognormal: [2.92, 3.48] }` | lognormal 0.342 · exp 0.358 · normal 0.393 · … |
| Units per line (0 dropped) | 122,337 | 1.87 | 2.40 | `{ lognormal: [1.70, 1.12] }` | **normal 0.359** · lognormal 0.401 · exp 0.415 · … |
| Units per wave | 9,707 | 22.2 | 4.9 | `{ normal: [22.2, 4.9] }` | normal 0.363 · triangular 0.367 · lognormal 0.373 · … |
| Picks per wave (distinct item and place) | 9,707 | 11.6 | 6.7 | `{ uniform: [1.0, 26.0] }` | **normal 0.093** · uniform 0.152 · triangular 0.159 · … |

What this shows:

- **Arrivals are bulk releases, not a stream.** 98% of the gaps between orders
  are 0, and `fitDistribution` warned about it (the warning added in the
  BPIC19 study). A release run (creation times less than 15 minutes apart)
  holds 112 orders on average, and a day has 1 to 5 runs. The gaps over 0 are
  mostly nights and weekends, so no single family fits them (D 0.32).
- **Strongly non-stationary.** By hour, 38% of the orders are created between
  07:00 and 08:00, with smaller peaks at 11:00–13:00 and 15:00–17:00, and almost
  none outside 06:00–18:00. By weekday, Monday to Thursday carry 18–25% each,
  Friday 11%, Sunday 1% and Saturday nothing. Orders per day vary far more
  than a Poisson day would: variance over mean is 98 (183 orders a day on
  average, SD 134).
- **Order sizes have long tails.** 59% of orders have one line, but one has
  408. Counts like these are whole numbers with a mass at 1, and none of the
  five continuous families fits them (D 0.34–0.40). The units per wave are
  capped by the cart (24), which no family can say either.
- **AIC and KS disagree again** for picks per wave (the uniform wins on AIC,
  the normal has the lower D) and for units per line (lognormal on AIC, normal
  on D).

### Storage strategies

The four strategy files place the same items in other locations. 89–94% of
the picked units have their item and size in each file; the comparison uses
the 170,078 units (79%) that are in all four and have a known location
as recorded. For each of 1,500 waves drawn at random (seeded), the walk was
measured two ways:

- **Reference:** on the real coordinates, along the rows and through the best
  of the three cross-aisles, with a nearest-next tour improved by reversing
  stretches, from the first cross-aisle point. Where a strategy keeps an item
  in several locations, the one nearest that point is used.
- **openflow3d:** a `PickArea` sized from the counts (below), route `"short"`,
  each wave one listed order with one line per distinct item and place, and
  each location mapped to the aisle, bay, side and level it is nearest to. Its
  statistic `picks.tourDistance` is the walk.

| Strategy | Reference walk (m) | openflow3d walk (m) |
|---|---:|---:|
| Class-based | 253 | 297 |
| Hybrid | 261 | 282 |
| Random | 336 | 379 |
| Dedicated | 350 | 420 |
| As recorded (`Picking_Wave.csv`) | 400 | 443 |

Differences in the reference walk, paired over the same waves (95% bootstrap
interval): class-based − hybrid −7.1 m [−9.6, −3.6]; hybrid − random −75 m
[−81, −73]; random − dedicated −14 m [−18, −9]; dedicated − as recorded −50 m
[−53, −47].

- **The ranking is reproduced except for the closest pair.** openflow3d puts
  hybrid before class-based; in the reference they are 7 m apart (3%) and the
  other gaps are 14–75 m. The order of the other three, and the large gap
  between the first two and the rest, are the same.
- **The model walks 8–20% further.** Its area has one block with a cross-aisle
  at each end; the real hall has a third cross-aisle in the middle, which
  shortens walks between rows. A pick area cannot have a middle cross-aisle
  (see open problems). Strategies that keep stock near the front (hybrid) lose
  least from that.
- This compares walking only. The record's own analysis, in its notebook, was
  not used, so this is not a check against the author's results.

### A bound on picking speed

The model: one `PickArea` with 17 aisles (the cross-aisle rows), 34 bays a
side (the distinct x positions), 4 levels, 1.6 m bays and 9.4 m between aisle
centres, all taken from the counts and spacings in `Storage_Location.csv`;
the desk at the front of the first aisle (an assumption: the record does not
say where tours start). One picker works through 600 real waves (as recorded,
one line per distinct item and place, 1.82 units a line) for 24 hours, never
short of work. The cited defaults (the table of cited defaults, `docs/defaults.md`, with
the setup time raised to 180 s): `setupTime` 180 s a tour, `pickTime` 12 s a
line, `dropTime` 20 s, walking 1.2 m/s. The model sets each of these itself,
so it does not depend on which defaults the library has. With them a
tour takes 694 s and walks 446 m, and the picker manages 52.8 lines or **96
units an hour**.

What the data can say about speed is a lower bound, under an assumption: an
operator who is given waves on a day finishes them that day, starting no
earlier than they were released. Then for each operator-day the rate needed
is the largest of (units released at or after time r) ÷ (end of day − r).
Operator-days with a release within 30 minutes of the end are left out.

| Assumed end of the day | Operator-days | Median | 75th pct. | 90th pct. (95% interval) | 95th pct. | Share above 96 units/h |
|---|---:|---:|---:|---:|---:|---:|
| 17:00 | 1,049 | 21 | 52 | 130 (112–161) | 209 | 14% |
| 18:00 | 1,114 | 18 | 46 | 86 (80–93) | 130 | 8% |
| 20:00 | 1,154 | 14 | 33 | 58 (51–61) | 85 | 4% |

Most operator-days are light (median 119 units), so pickers did other work
too; only the busiest days say anything about speed. `calibrateSite` (new, see
below) then found the value of one variable, the others at their defaults, for
which the model picks at the bound (75 runs each; the model has no random
draw here, so the holdout error equals the fit error):

| Target (units/h) | Variable | Fitted | Best tenth | Error |
|---|---|---:|---:|---:|
| 96, the model's own output at 180 s (recovery) | `setupTime` | 189 s | 155–199 | −1.0% |
| 130 (90th pct., end 17:00) | `setupTime` | 0 s (bottom of range) | 0–48 | −1.1% |
| 130 | `pickTime` | 1 s (bottom of range) | 1–4.1 | −13% |
| 130 | crew `speed` | 2.40 m/s | 2.39–2.45 | +0.1% |
| 112 (interval low) | `setupTime` | 63 s | 52–151 | +2.0% |
| 161 (interval high) | `setupTime` | 0 s | 0–48 | −20% |
| 209 (95th pct., end 17:00) | `setupTime` | 0 s | 0–48 | −39% |
| 58 (90th pct., end 20:00) | `setupTime` | 659 s | 578–700 | −2.6% |

What calibration recovers, and what it means for the defaults:

- **Recovery works.** From the model's own output, the setup time comes back
  at 189 s for a true 180 s. The count of lines moves in steps, so several
  values fit almost equally (155–199 s).
- **It recovers a bound, not a value.** With no picking times, the target is
  the assumed day's end. If the busiest tenth of operator-days ended by 17:00,
  the defaults are too slow for them: the setup time would have to be near 0,
  walking twice as fast as people walk, or a pick time below 1 s a line, none
  of which is believable alone. If the day ran to 18:00 or 20:00, or work was
  carried to the next day, the defaults fit (setup up to 659 s would).
- **So the data neither confirms nor contradicts the cited defaults.** At
  defaults the model is slower than 8–14% of the operator-days (by the end
  assumed), which points to either faster setups than 180 s a tour (the
  largest single part of a tour here, 26%) or days longer than the releases
  suggest. Timestamps of wave start and end would settle it.

### Driven by the fitted figures

A day of orders from an `orders` stream with the hourly profile above as its
rate and lines per order `{ lognormal: [2.92, 3.48] }`, picked by 7 people (the
median number of operators a day) four orders a tour, gave 177 orders a day
(observed 183) but 518 lines (observed 687), with an order cycle of 8.5
minutes. Two limits show:

- An order stream is a Poisson process with a rate by hour. It cannot make
  bulk releases of about a hundred orders at once, and its rate repeats every
  day, so it says nothing of the weekday pattern or the day-to-day spread.
  Bulk releases have to be given as a `list` of orders, as the calibration does.
- The lognormal fitted by maximum likelihood has a lower mean (2.9) than the
  sample (3.75), because a few very large orders sit far out in the tail.
  Lines per order needs a discrete distribution, or the empirical one.

### Open problems

1. **`calibrate` could not calibrate a pick area.** It runs scenarios only, and
   pick areas are in the operations file. **Added**: `calibrateSite(site, vars,
   targets, opts)` in `openflow3d/operations`, `calibrate` for a scenario with
   its operations file (test: `test/operations-calibrate.test.ts`).
2. **No middle cross-aisle.** A `PickArea` has a cross-aisle at each end only.
   Real halls often have more; two areas side by side cannot share tours.
3. **No bulk arrivals and no weekly pattern** in an order stream (above).
   An option for orders in batches (a count per arrival) and a period of a
   week would cover this data.
4. **Tours by orders, not by capacity.** `batch` counts orders; these waves are
   filled to a cart of 24 units, splitting orders. A capacity in units would
   say that.
5. **One pick time per line.** The time cannot depend on the units in the
   line; here a line averages 1.8 units.
6. **Column names.** `readEventLog` knows a fixed list of names; a way to say
   which column is the case, the activity and the time would read files such
   as this one as they are. **Added**: `readEventLog(text, { columns: { load:
   'case', event: 'activity', t: 'time' } })` names them (docs/data.md).
7. **No discrete families.** Lines per order and units per line are counts;
   `fitDistribution` tries continuous families only (its empirical fit is
   `smooth`, drawing between the observed values). A scenario can draw the
   observed counts themselves with `{ "empirical": [counts] }` (no `smooth`);
   a parametric count family (geometric, negative binomial) is still
   missing.

## Pending datasets

### Port of Barcelona: terminal access times

These are the files `od_ta_bdpt_2020.csv` to `od_ta_bdpt_2026.csv` on the
Port of Barcelona open-data portal. The licence is reported as CC BY-SA 4.0
but was not confirmed: the portal's firewall refused this client's requests,
including the record page. The plan:

- fit access and turnaround times by hour of day;
- calibrate the service time of a gate model against them.

The files appear to hold average times per time slot rather than one row per
truck. Fits to slot averages describe the averages, not single trucks, so the
gate model would be calibrated to the slot means.

Under CC BY-SA, only derived figures (fitted parameters, tables) would be
published here, never the data. Material adapted from the data would carry
CC BY-SA 4.0.

## Reproducing

Download the BPI Challenge 2019 (OCEL) record yourself from 4TU.ResearchData
(DOI 10.4121/46a7e15b-10c7-4ab2-988d-ee67d8ea515a.v1). Use any folder outside
the repository. The data is never committed.

```sh
D=~/data/bpic19 && mkdir -p "$D/extracted"
curl -L --fail -o "$D/BPIC19.zip" https://data.4tu.nl/file/46a7e15b-10c7-4ab2-988d-ee67d8ea515a/ae11f6ca-2824-407d-98ea-ec8bc456e714
md5sum "$D/BPIC19.zip"     # 6890a7ff8d9af6b40c343489f39ddbbd (macOS: md5)
unzip -q "$D/BPIC19.zip" -d "$D/extracted"   # 1.5 GB

npm run build
node scripts/real-data/ocel1-to-csv.mjs "$D/extracted/BPIC19.jsonocel" "$D/bpic19.csv" "$D/sample.jsonocel" 20000   # about 20 s
node --max-old-space-size=6000 scripts/real-data/bpic19.mjs . "$D/bpic19.csv" "$D/sample.jsonocel" "$D/results.json"   # about 1.5 min
```

`results.json` holds every fit (with all candidates), the calibration runs and
the hour-of-day counts. The second script reads the CSV into memory and needs
about 3 GB.

For the footwear study, download the record from Mendeley Data (DOI
10.17632/pf2w725pw3.1) in a browser ("Download All": the file links refuse
scripts) and unzip only the CSV files into a folder outside the repository:

```sh
D=~/data/footwear && mkdir -p "$D/extracted"
unzip -j "$D/pf2w725pw3-1.zip" '*.csv' -d "$D/extracted"   # use the zip's own name
npm run build
node scripts/real-data/footwear.mjs . "$D/extracted" "$D/results.json"        # about 30 s
node scripts/real-data/footwear.mjs . "$D/extracted" "$D/results.json" 9707   # every wave in the storage comparison
```

`results.json` holds every fit, the hour and weekday counts, the operator-day
bounds, the walks by strategy with the paired intervals, and each calibration.
The waves are sampled with a fixed seed, so the figures above come back the
same.

## Credits and licences

- **BPI Challenge 2019 (OCEL)**: Shahrzad Khayatbashi, Olaf Hartig and Amin
  Jalali (2023), 4TU.ResearchData, DOI 10.4121/46a7e15b-10c7-4ab2-988d-ee67d8ea515a.v1,
  CC BY 4.0. It is derived from Boudewijn van Dongen (2019), *BPI Challenge
  2019*, 4TU.ResearchData, DOI 10.4121/uuid:d06aff4b-79f0-45e6-8ec8-e19730c248f1,
  CC BY 4.0. The figures on this page are our analysis of that data (changes:
  filtered to 2018, reduced to items, activities and times). The data's
  authors and publisher do not endorse them.
- **Order Picking Dataset from a Warehouse of a Footwear Manufacturing
  Company**: Rodrigo Furlan de Assis (2024), Mendeley Data, V1, DOI
  10.17632/pf2w725pw3.1, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).
  The figures on this page are our analysis of that data (changes: the CSV
  files only, reduced to counts, fits, walks and bounds; locations mapped onto
  an invented grid). The author does not endorse them.
- **Port of Barcelona open data** (pending): Port de Barcelona open-data portal,
  terminal access times. Only derived figures would be shown, under
  CC BY-SA 4.0.
