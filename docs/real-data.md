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
| Order picking in a footwear manufacturer's warehouse: picking waves and customer orders | CC BY 4.0 | Not yet: the repository's file links are behind a browser check that scripts cannot pass |
| Port of Barcelona open data: truck access times at a container terminal | CC BY-SA 4.0 (to be confirmed) | Not yet: the portal refused automated requests |

The two pending datasets have their own sections at the end.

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
  right tails. Gamma and Weibull would probably fit them better, but
  `fitDistribution` does not try them because scenarios cannot express them
  yet.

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
5. **More families.** Gamma and Weibull, which scenarios cannot express yet,
   and a choice between AIC and KS for the ranking.
6. **XES in.** `toXes` writes XES, but `readEventLog` cannot read it. The
   original BPI Challenge 2019 file is XES (729 MB).

## Pending datasets

### Order picking in a footwear manufacturer's warehouse

This is a Mendeley Data record, DOI 10.17632/pf2w725pw3.1 (CC BY 4.0). The plan
is to use `Picking_Wave.csv`, `Customer_Order.csv`, `Product.csv`,
`Storage_Location.csv` and the README:

- fit the inter-arrival times of customer orders, the durations of picking
  waves and the throughput of each picker;
- calibrate the picking time of a small picking model against the observed
  throughput of a wave.

The record's file list can be read with a script. The file links themselves
answer with a browser check (HTTP 403 to scripts). To try it, download the five
files in a browser and check them against the SHA-256 values that Mendeley
lists.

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

## Credits and licences

- **BPI Challenge 2019 (OCEL)**: Shahrzad Khayatbashi, Olaf Hartig and Amin
  Jalali (2023), 4TU.ResearchData, DOI 10.4121/46a7e15b-10c7-4ab2-988d-ee67d8ea515a.v1,
  CC BY 4.0. It is derived from Boudewijn van Dongen (2019), *BPI Challenge
  2019*, 4TU.ResearchData, DOI 10.4121/uuid:d06aff4b-79f0-45e6-8ec8-e19730c248f1,
  CC BY 4.0. The figures on this page are our analysis of that data (changes:
  filtered to 2018, reduced to items, activities and times). The data's
  authors and publisher do not endorse them.
- **Order picking dataset, footwear warehouse** (pending): Rodrigo Furlan de
  Assis (2024), Mendeley Data, DOI 10.17632/pf2w725pw3.1, CC BY 4.0.
- **Port of Barcelona open data** (pending): Port de Barcelona open-data portal,
  terminal access times. Only derived figures would be shown, under
  CC BY-SA 4.0.
