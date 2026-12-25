# Stock scans against the book

A warehouse system's stock records drift from what is really in the racks: a
tote put back in the wrong place, a pallet taken without a scan, a count typed
wrong. Sites check them with **inventory scans**: a robot or a drone that
drives or flies along the racks and reads each label, an RFID portal or
reader that sees tagged pallets and totes, or people with handheld scanners
counting a few places a day (cycle counts). Each of these exports a list of
what it saw where, as CSV or JSON.

`openflow3d/operations` reads such an export, puts each reading in a place of
the scenario's storage aisles, and compares it with the **book**: what the
simulated site holds there, or what the warehouse system says in an export of
its own. It tells you, place by place, where the two differ, how accurate the
book is, and which places to look at first. The result shows on a screen
(`<StockScanView>`) and in 3D, and can start a what-if run from the stock the
scan saw.

How the scan is made is out of scope: openflow3d only reads the export. It
never fetches anything: an image reference in the export is kept as text.

The module is experimental (v1.x): it may change in a minor release, with a
CHANGELOG note. It is not part of `openflow3d.js` or any page bundle.

## Quick start

```ts run
import { adoptScan, checkStockScan, operationsTimeline, runOperations } from 'openflow3d/operations';

// One small storage aisle: 2 levels, 3 bays, a place either side of each bay; 6 totes of 3 items.
const site = {
  version: 1 as const,
  seed: 1,
  nodes: [
    { type: 'aisle' as const, id: 'aisle-1', position: [0, 0, 0] as [number, number, number], levels: 2, bays: 3, output: 'out', fill: { count: 6, skus: 3 } },
    { type: 'sink' as const, id: 'out' },
  ],
};
const operations = { operations: 1 as const };
const built = operationsTimeline(site, operations).context;

// What a handheld count of three places exported: location, item, count, when, how sure.
const scan = `Bin;Article;Qty;Counted;Score
A1-01-01-L;SKU-0001;1;07/12/2026 06:10;98
A1-02-01-L;EMPTY;;07/12/2026 06:11;97
A1-03-01-R;SKU-0003;2;07/12/2026 06:12;55`;

const r = checkStockScan(built, scan, {
  map: {
    fields: { location: 'Bin', sku: 'Article', quantity: 'Qty', time: 'Counted', confidence: 'Score' },
    location: { pattern: '{aisle}-{bay:2}-{level:2}-{side}', aisles: { A1: 'aisle-1' } },
    dates: { dayFirst: true, zone: 'Europe/Paris' },
    minConfidence: 0.8,
  },
});

console.log(r.counts); // places by status: match, wrong-item, empty-but-booked, ...
console.log(`location accuracy ${((r.accuracy.locations.share ?? 0) * 100).toFixed(1)}%`);
for (const l of r.exceptions) console.log(l.location, l.status, l.text);

// A what-if from the scanned stock: the places the scan read (and trusted) as it saw them, the rest as booked.
const { start } = adoptScan(r);
const run = runOperations(site, operations, { duration: 600, startStock: start });
console.log(run.built.startStock?.label); // "What-if: stock as scanned (2026-12-07 05:12 UTC), not the book stock"
```

`checkStockScan(site, scan, { map, book?, minConfidence? })` does it in one
call. The parts, for when you want them apart:

- `bookStock(site)`: the simulated site's stock now, place by place (its book),
  and the size of each aisle;
- `readBookStock(text, aisles, map)`: the book from a warehouse system's export instead;
- `readStockScan(text, aisles, map)`: the scan's readings, each in its place, and
  every row that could not be used, with its line and why;
- `reconcileStock(book, scan, { minConfidence? })`: the comparison;
- `adoptScan(reconciliation)`: the stock to start a what-if run from.

## The mapping file

A scan export names its columns and its locations its own way. A small JSON
file says how to read it (`validateScanMap(map)` lists what is wrong with one).
Everything in it is optional: columns are found by their usual names
(`location`, `bin`, `sku`, `item`, `article`, `qty`, `lpn`, `pallet`, `tag`,
`timestamp`, `confidence`, `image` and others, whatever their case) and the
locations are read as `{aisle}-{bay}-{level}-{position}`.

```json
{
  "scanMap": 1,
  "fields": { "location": "Location", "sku": "Article", "quantity": "Qty", "lpn": "Tote ID",
              "time": "Scanned (local)", "confidence": "Score", "image": "Image" },
  "location": { "pattern": "{aisle}-{bay:2}-{level:2}-{position}", "aisles": { "A01": "aisle" } },
  "dates": { "dayFirst": true, "zone": "Europe/Paris" },
  "minConfidence": 0.8,
  "coverage": "listed"
}
```

| Key | What it says |
|---|---|
| `format` | `csv` or `json`. Default: JSON if the text starts with `[` or `{`. A CSV may be separated by commas, semicolons or tabs. |
| `records` | In a JSON export, where the list of readings is, as a dotted path (`data.readings`). Default: the file itself if it is a list, else its only list. |
| `fields` | The column (CSV) or field (JSON, a dotted path such as `pallet.id`) of each of `location`, `sku`, `quantity`, `lpn` (pallet, tote or tag number), `time`, `confidence` and `image`. A column the map names that isn't there is an error. |
| `location` | How a location code names a place: see below. |
| `dates.dayFirst` | `true`: 03/04/2026 is 3 April. Default `false`: 4 March. A date that can only be read the other way (21/12/2026 without `dayFirst`) is reported, not guessed. Times can also be ISO (`2026-12-07T06:10:00+01:00`) or seconds or milliseconds since 1970. |
| `dates.zone` | The time zone of times written without an offset: `+01:00`, `Z`, or a name such as `Europe/Paris` (summer time included). Default UTC. Times are reported in UTC. |
| `minConfidence` | Readings with less confidence than this (0 to 1) aren't trusted. Confidence can be written 0 to 1, as a percentage (`93%`) or as 0 to 100. Default 0. |
| `empty` | Item values that mean the place was seen empty. Default `EMPTY`, `NONE`, `-`. A blank item or a quantity of 0 means so too. |
| `noRead` | Item values that mean a label couldn't be read. Default `NOREAD`, `NO READ`, `?`. |
| `coverage` | `listed` (default): only places with a reading were scanned. `aisles`: every place of each aisle with a reading was, so one with no reading was seen empty (for exports that leave empty places out). |
| `rescan` | Seconds. Of a place read more than once, readings older than its latest by more than this are from an earlier pass and don't count. Default 300. |
| `book` | For a book export whose columns differ: its own `format`, `records` and `fields` (`location`, `sku`, `quantity`, `lpn`). |

### Locations

A rack place in openflow3d is in a storage aisle, at a bay (along the aisle,
the first one nearest the front, where the lifts are), a level (from the
floor up) and on the left or right side looking from the front; in a rack two
deep also at the front or the back. `location.pattern` says where each is in
the code:

- `{aisle}`: the aisle's code; `location.aisles` maps codes to the scenario's
  aisle ids (`{ "A01": "aisle-1" }`); without it the ids are the codes,
  whatever their case.
- `{bay}`, `{level}`: numbers, from `location.first.bay` and `.level` (default 1).
- `{position}`: a number for the side (and depth). By default 1 is left and 2
  right; in a rack two deep 1 to 4 are left front, left back, right front,
  right back. `location.positions` gives another order, such as
  `["right", "left"]`, and `location.first.position` another first number.
- Or `{side}` (with `{deep}`, from `first.deep`, in a rack two deep): `L` or `R`
  by default, other codes in `location.sides` (`{ "W": "left", "E": "right" }`).
- `{bay:3}` writes the bay with 3 digits when openflow3d makes a code for a
  place no reading names (in the results). Reading takes any number of digits.

Everything else in the pattern is written as it stands. A code that doesn't
fit, an aisle that isn't in the site, or a bay, level or position beyond the
rack leaves its row out, with a message that says which and what the rack
has: `location "A01-25-01-1": bay 25 is not in aisle "aisle", whose bays are 1 to 24`.

Other things the reader does with rows:

- A time it can't read keeps the reading, without its time, and says so.
- Of a place read in two passes (more than `rescan` apart), only the later counts.
- The same pallet number read twice in one place counts once; read in two
  places, both count and the second is reported.
- Columns no field was read from are listed in `ignored`.

## How places compare

Every place of each aisle the scan read gets one status, compared item by item
(by `sku`) with its quantity:

| Status | When |
|---|---|
| `match` | The same items in the same quantities, or empty in both |
| `wrong-item` | An item booked there wasn't seen, and an item not booked there was (two totes put back in each other's places) |
| `empty-but-booked` | The book has stock there; the scan saw the place empty |
| `missing` | An item booked there wasn't seen, and nothing else was (a place with more than one item) |
| `occupied-but-empty` | The book has the place empty; the scan saw stock |
| `unexpected` | An item not booked there was seen, beside all those booked |
| `quantity-mismatch` | The same items, in other quantities |
| `low-confidence` | A reading under `minConfidence`, or a label that couldn't be read: count it again |
| `not-scanned` | No reading (with `coverage: "listed"`) |

Pallet numbers don't change the status: where both sides have them and they
differ, the place has `lpnDiffers: true`. `exceptions` lists the places with
the first seven statuses, most serious first in the order of the table, and
of the same status the one with most units off first.

The simulated site's book counts a load as one unit unless its
`data.quantity` says more; its item is `data.sku` and its pallet number
`data.lpn`. A place in the model holds one load, so a place with two items
needs a book export (or a load with a quantity of 2) to show.

## Accuracy

Three figures, as warehouses usually report inventory record accuracy. Each
counts only the **places counted**: those the scan read with readings to
trust (not `not-scanned`, not `low-confidence`).

- **Location accuracy** = places whose items and quantities agree exactly
  (empty in both counts as agreeing) ÷ places counted. A place with one unit
  too many is wrong: there is no tolerance.
- **Item accuracy** = items whose total quantity over the places counted is
  the same in the scan and the book, wherever they are ÷ items on either side
  in those places. An item put in the wrong place is wrong by location and
  right by item.
- **Unit accuracy** = 1 − (units off, summed place by place and item by item)
  ÷ (units the book has in the places counted), at least 0. A unit in the
  wrong place counts twice: missing in one place, extra in another.

Each is a `share` from 0 to 1, with the counts it came from; `null` when
nothing was counted.

## On the screen and in 3D

<!-- ts-prelude
import type { Timeline } from 'openflow3d';
import type { LocationCheck, StockReconciliation } from 'openflow3d/operations';
import { FlowView } from 'openflow3d/three';
declare const container: HTMLElement;
declare const timeline: Timeline;
declare const r: StockReconciliation; // from checkStockScan, as above
declare const place: LocationCheck | undefined;
declare function setPlace(place: LocationCheck | undefined): void;
declare function startWhatIf(): void;
-->

```tsx
import { StockScanView } from 'openflow3d/operations/react';
import { scanColors, scanMarkers } from 'openflow3d/operations/three';

const view = new FlowView({ container, source: timeline, colorOf: scanColors(r) });
const markers = scanMarkers(view, r, { onPick: (place) => setPlace(place) });

<StockScanView scan={r} location={place?.location ?? null} onLocation={setPlace} onAdopt={startWhatIf} />;
```

- **`<StockScanView>`**: the accuracy, a check box for each status with its
  count (to filter), each aisle's two sides with a box per place in the colour
  of its status (`SCAN_COLORS`), and the places to look at. Click a place, in
  the grid or the list, for its items as booked and as scanned, pallet
  numbers, confidence, the time of the scan and the image reference, written
  out and never loaded. `show`/`onShow` and `location`/`onLocation` can be
  kept outside; `onAdopt` adds the button for a what-if run.
- **`scanColors(r, show?)`**: for a view's `colorOf`: each load in a rack place
  gets the colour of its place's status, faded if its status isn't in `show()`.
- **`scanMarkers(view, r, { show?, onPick? })`**: a see-through box round each
  place to look at (by default every exception), so an empty place booked full
  shows too, where there is no load to colour; `setShow(statuses)` changes
  which; `pickAt(x, y)` and `onPick` give the place clicked, a box or a load.

The [example page](../examples/browser/stock-scan.html) shows the invented
robot export below over the goods-to-person rack, in 3D and on the screen.

## A what-if from the scan

`adoptScan(r)` gives the stock to start a run from: each place the scan read
with readings to trust as it saw it, every other place as the book has it. A
place holds one load, so where there is more than one item the one with most
units is kept (and listed in `dropped`). Give it to `runOperations`,
`operationsTimeline` or `buildOperations` as `startStock`: the aisles it names
start with that stock in place of their `fill`, the others as before. The run
says where its stock came from in `built.startStock.label` (by default
"What-if: stock as scanned (…), not the book stock"): show it with the run,
as the example page does. A run from other stock draws other random numbers,
so compare the two runs as two runs, over several seeds. Orders for an item
the scan didn't find wait for it, as for any item out of stock.

## Command line

```sh
openflow3d stock-scan examples/scenarios/goods-to-person.json \
  --scan examples/operations/stock-scan/goods-to-person-scan.csv \
  --map examples/operations/stock-scan/scan-map.json
```

prints where the scan was, the three accuracies, the count of each status,
the places to look at, most serious first, and on stderr every row not used,
with its line. `--json` gives it all as data. Other options: `--operations`
(the site's operations file), `--book book.csv` (compare with a warehouse
system's export instead of the site's stock), `--now t` (the site's stock
at `t`: seconds of simulated time, or a clock time `HH:MM` or `HH:MM:SS`
such as `6:00`), `--seed`, `--min-confidence`,
`--strict` (exit 1 if any row was not used), and `--adopt`, which runs the
site from the book and from the scanned stock for `--duration` seconds and
prints both sets of KPIs side by side, labelled; `-o start.json` writes that
start stock.

The MCP tool `stock_scan` does the same comparison for an assistant, with the
export given as text ([AI assistants](ai.md)).

## The example

`examples/operations/stock-scan/` has an **invented** export of a
rack-scanning robot over the one storage aisle of
`examples/scenarios/goods-to-person.json` (8 levels, 24 bays, 384 places;
seed 7), with its map. The robot code, column names, times and scores are
made up. It was made from the site's stock with deliberate differences:

- two totes swapped (`A01-02-02-1` and `A01-03-02-1`: wrong item);
- two places read empty that the book has full, one read full that it has empty;
- a second item seen beside the booked one, two totes of one item where one is booked;
- two readings with a low score and one label not read (count again);
- five places at the top right not scanned (the robot couldn't reach them);
- rows the reader refuses: bay 25 of a 24-bay aisle, an aisle `A02` the site
  doesn't have, a month 13, and an earlier pass over one place.

```sh
openflow3d stock-scan examples/scenarios/goods-to-person.json \
  --scan examples/operations/stock-scan/goods-to-person-scan.csv \
  --map examples/operations/stock-scan/scan-map.json --adopt --duration 1800
```

gives location accuracy 98.1% (369 of 376 places counted), item accuracy
98.3% and unit accuracy 97.2%, then the same site from the scanned stock: one
of the items read empty is no longer in stock, and its order lines wait.
