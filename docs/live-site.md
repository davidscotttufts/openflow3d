# A live site: warehouse event feeds

`LiveSite` (in `openflow3d/operations`, experimental) keeps a site's
[operations](operations.md) current from what has really happened, as a
site's warehouse, yard or labour system tells it: trucks that arrive, go to a
door, are unloaded or loaded and leave (or never come), orders released,
picked, packed, loaded and shipped, tasks started and finished by people and
vehicles, stock moved, and shifts begun and ended.

- The screens show it in place of a run: `<DoorBoard site={() => live.site}>`,
  `<TruckLists>`, `doorStates`, `truckStates`, and with stock `<StockView>` and
  `stockState`.
- Forecasts start from it: `live.forecastTrucks()` runs `forecastTrucks` from
  the site as it is, so a truck already at a door goes on with the loads it has
  left and is not queued again; `live.tryChanges(plans)` tries changes on what
  is left of the day; `live.planAgainstActual()` gives work booked against
  work done. Up to now, the work done is the loads the feed reported unloaded
  and loaded, at the times it told them (on trucks with a `leaveBy`; an order
  loaded on a truck that tells no progress counts as one load). The forecast
  from now starts from the site as it is, as `forecastTrucks` does, and what
  is booked comes from the trucks' real arrival times.
- `live.observedState()` gives `startFromState` the stock in the scenario's
  storage aisles ([data.md](data.md)).

Nothing else changes: no scenario field, no operations field, no existing
result, no page script. It runs no model of its own until you ask for a
forecast.

## The events

One event is a JSON object (`schema/wms-events-v1.json`, checked by
`checkWmsEvent`). Every event has a `source` (the system that sent it), a
`seq` that rises by at least 1 per event from that source, a time `t` and a
`kind`. Names of trucks and doors are those of the operations file; a
[mapping file](#the-mapping-file) turns a site's own names into them.

| `kind` | Needs | May have | What it does |
|---|---|---|---|
| `truck.arrived` | `truck` | `at` | The truck is waiting for a door. |
| `truck.at-door` | `truck`, `door` | `at` | The truck stands at the door (also without an arrival first). |
| `truck.progress` | `truck`, `unloaded` or `loaded` | `at` | Loads off and on so far, running totals: one below what was told before, or over the loads the truck is booked for (`loads`, or `takes` for loading at a "both" door; the door's capacity without them), is a `conflict`, and so are loads put on at a door that only unloads trucks, or taken off at one that only loads them. |
| `truck.departed` | `truck` | `at` | It has left; the door is free. A truck that has not come yet (no `truck.arrived` or `truck.at-door`), or that would leave before it came, is a `conflict`. |
| `truck.cancelled` | `truck` | `at` | It will not come. |
| `order.released`, `.picked`, `.packed`, `.loaded`, `.shipped` | `order` | `truck` | The order has come so far. Told out of order, it stays at the furthest stage. An order loaded on a truck that tells no progress of its own counts as one load on it. |
| `task.started`, `task.finished` | `task`, `person` or `vehicle` | `what`, `order`, `truck`, `to` | A task under way, and done. |
| `stock.moved` | `item`, `from` or `to` | `qty` (default 1), `load` | Loads of an item taken from a place, put at one, or both. |
| `shift.started`, `shift.ended` | `person` or `crew` | | On shift or off. |

`t` is seconds of simulated time (from the start of the operations file's
day), or, with a `start` in the mapping or the options, Unix seconds or a date
and time such as `"2026-03-02T07:15:00Z"`. `at` names the dock or yard a truck
is booked at, where two have a truck of the same name. Anything else goes in
`info`, which is kept, not read.

A payload is one event, a list of at most 1000, or the same as JSON text or
bytes of at most 65536 characters (`WMS_LIMITS`).

### Order, and what is refused

Events are ordered by sequence number per source, as `LiveConveyor` orders
controller messages: a repeat is a **duplicate**, a lower number is **late**
(unless it fell by more than 1000: the sender started again), and numbers
skipped count as `missed` on the source. Nothing is thrown: each event ends
as one of

| Result | When |
|---|---|
| `applied` | It was so, and the site now shows it. |
| `duplicate`, `late` | Out of sequence, as above. |
| `invalid` | Malformed: not JSON, a field missing or of the wrong kind, a time before the day. |
| `unknown` | It names a truck, door, dock, yard or crew the site does not have. Its sequence number is not used up. |
| `conflict` | It cannot be so now: a truck at a door that has another, one that has already left, progress that falls or goes over the booked loads, more stock taken than there is, a task already under way. |
| `tooLarge`, `dropped` | Over a size cap: text, batch, CSV file, or more sources, orders, tasks, places or people than followed. |

`live.stats` counts them; `live.problems` keeps the newest 100 with the
reason, source, sequence number and kind; `live.sources` gives each source's
last number and how many it skipped.

## A short example

```ts run
import { LiveSite, WmsReplay, parseWmsRecording, type WmsMap } from 'openflow3d/operations';

// An invented site: two receiving doors that share a yard, three booked trucks.
const dock = (id: string, z: number) => ({ type: 'dock', id, position: [0, 0, z], mode: 'inbound', interval: 3600, capacity: 20, handlingTime: 30, output: 'out' });
const scenario = { version: 1, seed: 1, duration: 14400, nodes: [dock('door-1', 0), dock('door-2', 6), { type: 'sink', id: 'out' }] };
const operations = {
  operations: 1,
  yards: [
    {
      id: 'yard',
      doors: ['door-1', 'door-2'],
      appointments: [
        { id: 'T1', at: 1800, loads: 20, leaveBy: 4800 },
        { id: 'T2', at: 2400, loads: 12, leaveBy: 6000 },
        { id: 'T3', at: 3600, loads: 16, leaveBy: 7200, late: { uniform: [0, 1800] } },
      ],
    },
  ],
};
// The site's own field names and codes (assumed, for the example).
const map: WmsMap = {
  version: 1,
  start: '2026-03-02T06:00:00Z',
  fields: { source: 'System', seq: 'SeqNo', t: 'Time', kind: 'Code', truck: 'Trailer', door: 'Door', unloaded: 'Off' },
  kinds: { ARR: 'truck.arrived', DCK: 'truck.at-door', PRG: 'truck.progress', DEP: 'truck.departed' },
  codes: { door: { D1: 'door-1', D2: 'door-2' } },
};
const live = new LiveSite(scenario, operations, { map });
const yard = (seq: number, time: string, rest: Record<string, unknown>) => ({ System: 'YARD', SeqNo: seq, Time: `2026-03-02T${time}Z`, ...rest });
live.feed([
  yard(1, '06:28:00', { Code: 'ARR', Trailer: 'T1' }),
  yard(2, '06:31:00', { Code: 'DCK', Trailer: 'T1', Door: 'D1' }),
  yard(3, '06:42:00', { Code: 'ARR', Trailer: 'T2' }),
  yard(4, '06:44:00', { Code: 'DCK', Trailer: 'T2', Door: 'D2' }),
  yard(5, '06:45:00', { Code: 'PRG', Trailer: 'T1', Off: 14 }),
]);
live.feed(yard(5, '06:45:00', { Code: 'PRG', Trailer: 'T1', Off: 14 })); // sent twice
live.feed(yard(6, '06:46:00', { Code: 'ARR', Trailer: 'T9' })); // nobody booked a T9

console.log(live.now); // 2700: the last event applied, 06:45, is 45 minutes into the day
console.log(live.snapshot().doors.map((d) => `${d.id} ${d.status} ${d.truck ?? ''} ${d.done ?? ''}/${d.total ?? ''}`));
// [ 'door-1 unloading T1 14/20', 'door-2 unloading T2 0/12' ]
console.log(live.stats.duplicate, live.stats.unknown, live.problems.map((p) => p.reason));
// 1 1 [ 'seq 5 again', 'no truck "T9" is booked' ]

// From the site as it is: T1 has 6 pallets left at door-1, T2 12 at door-2.
const f = live.forecastTrucks({ seeds: [1, 2, 3, 4] });
for (const t of f.trucks) console.log(t.id, t.now, t.door ?? '', t.leaves.middle, t.late?.share);
// T1 at the door door-1 2940.02 0   (back at the door, then 6 pallets at 30 s)
if (f.trucks[0]!.now !== 'at the door' || f.trucks[0]!.leaves.latest! > 2760 + 60 + 6 * 30 + 30) throw new Error('T1 should go on where it is');

// Record what came, and replay it into a new site: the same state.
const recorded = new LiveSite(scenario, operations, { map, record: true });
recorded.feed(yard(1, '06:28:00', { Code: 'ARR', Trailer: 'T1' }));
recorded.feedCsv('System,SeqNo,Time,Code,Trailer,Door\nYARD,2,2026-03-02T06:31:00Z,DCK,T1,D1\n', 'gate.csv');
const again = new LiveSite(scenario, operations, { map });
new WmsReplay(again, parseWmsRecording(recorded.recording())).to(recorded.now);
console.log(JSON.stringify(again.snapshot()) === JSON.stringify(recorded.snapshot())); // true
```

## The mapping file

A site need not rename anything. A mapping (`schema/wms-map-v1.json`,
`validateWmsMap`) says, for its own events:

- `fields`: its name for each field: `{ "truck": "TrailerNo", "kind": "EventCode", "t": "Timestamp" }`.
  Fields it doesn't name are left out, so an export with many columns is fine.
- `kinds`: its event codes: `{ "ARR": "truck.arrived", "DCK": "truck.at-door" }`.
- `codes`: its codes for names, by list (`source`, `truck`, `at`, `door`,
  `order`, `task`, `person`, `vehicle`, `crew`, `what`, `item`, and `place` for
  `from` and `to`): `{ "door": { "D01": "door-1" }, "place": { "A-01": "aisle-1" } }`.
  A code not in a list is used as it is.
- `start`: the date and time of simulated time 0, for events with dates.

With a mapping, numbers written as text (`"SeqNo": "17"`) are read as numbers
and empty values count as missing. `new LiveSite` checks the mapping and that
the doors, trucks, docks, yards and crews it names are the site's, and throws
naming each that is not. `examples/live-site/forklift-dock-map.json` is a full
one.

## Where events come from

- **Any callback**: `live.feed(payload)` returns what happened to each event.
- **MQTT or WebSocket**: `connectMqtt(url, { topics, onMessage: live.handler() })`
  ([live.md](live.md)).
- **CSV**: `live.feedCsv(text, name)` reads a header row of field names (the
  site's own, with a mapping) and an event a row; a bad row is one problem
  that names its line.
- **A webhook (Node)**: `webhookReceiver` in `openflow3d/live/node` listens on
  127.0.0.1 unless told otherwise, needs a token of at least 16 characters as
  `Authorization: Bearer <token>` (401 without it, and the body is not read),
  takes JSON up to `maxBytes` (65536 by default) and CSV (`text/csv`, to
  `onCsv`) up to `maxCsvBytes` (8 MiB), refuses larger bodies with 413 before
  reading them through, and gives each sender `timeout` ms. It answers with
  `{ "results": [...] }`.
- **A drop folder (Node)**: `dropFolderWatcher` looks into a folder every
  `every` ms (2000 by default; no file system events, which differ between
  systems), and reads each new `.csv` file once, in name order, when its size
  and time have stopped changing since the look before. A file of the same
  name is not read again, so a system writes each drop under a new name. Files
  over `maxBytes` are skipped and counted. A file that can't be read (still
  locked by the system writing it, say) is tried again on each of the next two
  looks, then skipped; each failed read counts in `stats.errors`.

```ts run
import { webhookReceiver } from 'openflow3d/live/node';

const door = { type: 'dock', id: 'door-1', position: [0, 0, 0], mode: 'inbound', interval: 3600, capacity: 20 };
const site = new LiveSite({ version: 1, nodes: [door] }, { operations: 1, docks: { 'door-1': { appointments: [{ id: 'T1', at: 600 }] } } });
const hook = await webhookReceiver({ token: 'an-invented-token-for-the-docs', onPayload: (text) => site.feed(text), onCsv: (text, name) => site.feedCsv(text, name) });
const send = (headers: Record<string, string>) =>
  fetch(hook.url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ source: 'gate', seq: 1, t: 640, kind: 'truck.arrived', truck: 'T1' }) });
console.log((await send({})).status); // 401: no token
console.log(await (await send({ authorization: 'Bearer an-invented-token-for-the-docs' })).json()); // { results: [ 'applied' ] }
await hook.close();
```

In a service, the same with a drop folder (not run here):

<!-- ts-prelude
import type { LiveSite } from 'openflow3d/operations';
declare const live: LiveSite;
-->

```ts
import { dropFolderWatcher } from 'openflow3d/live/node';
const watcher = dropFolderWatcher({ dir: '/data/wms-drop', onFile: (text, name) => live.feedCsv(text, name) });
// ... watcher.stats, watcher.lastError; watcher.stop() to end.
```

A feed changes what the screens show and where forecasts start, so treat it as
untrusted: keep the webhook on 127.0.0.1 behind a proxy that does TLS, keep the
token out of code and logs, and see [SECURITY.md](../SECURITY.md).

## The screens, and forecasts from the site as it is

`live.site` is what `doorStates` and `truckStates` read of a site, kept from
the feed: doors with the truck at them and how far it is, yards with the trucks
waiting, and the bookings. A door's time to ready is the loads left at the
dock's `handlingTime`. Without a `<OpenFlowView>` to follow, render again when
something has come (the example page does it on its clock). `live.snapshot()`
is the same as plain data, with order counts by stage, tasks under way, who is
on shift and the stock by place.

`live.forecastInput()` gives the operations as they stand now, which
`live.forecastTrucks`, `live.tryChanges` and your own runs use:

- trucks that have left or are cancelled are taken off the list (the forecast
  lists them as they are, with no range);
- a truck at a door comes back to that door at `now` with only the loads it has
  left (at a "both" door being loaded, only what it has left to take); one
  waiting comes at `now`, in the order they came, and `arrivals` says they
  have;
- a truck at a door with all its booked loads done that has not left yet is
  taken off the list (`doneAtDoor` names it), so its door is free from `now`;
  `forecastTrucks` lists it at the door, leaving at `now`;
- trucks still to come keep their booking and luck, given that they had not
  come by `now`; with `{ due: true }` (for `tryChanges`, which has no
  `arrivals`) one whose booking has passed is booked on to `now`;
- orders loaded or shipped are taken off order lists; those of a truck that has
  left go on the next.

What is assumed: a truck back at its door at `now` backs up again (the dock's
own time to do so), so a forecast is that much late at most; at doors of a
shipping plan the truck keeps its booked loads and the plan's orders decide;
the rest of the site (conveyors, people, forklifts, stock not in storage
aisles) starts as the model has it at `now`, not as the feed tells, and `tryChanges`
runs from 0 with no trucks before `now`. Changes timed before `now` mean
nothing.

## Recording and replay

With `record: true`, `live.recorded` keeps every payload as `{ at, topic,
payload }`, `at` being the site's time when it came (a CSV file has the topic
`csv:<name>`), and `live.recording()` writes them as JSON lines.
`parseWmsRecording` reads them back, naming the line of the first problem, and
`new WmsReplay(live, records).to(t)` feeds each record due by `t` with the
site's clock at its time, then moves the clock on to `t`. Same site, same
recording: the same state and the same problems, at once or step by step;
`skip` leaves records out, to try a feed with an event lost.

## The example

`examples/live-site` has four hours of invented events from the invented
yard, warehouse and labour systems of the forklift site of
`examples/operations/forklift-dock.json`: `make-feed.mjs` makes
`forklift-dock-feed.jsonl` from a run of the site, in the systems' own fields
and codes (`forklift-dock-map.json`), with a duplicate, two events swapped, a
truck nobody booked and a payload that is not JSON put in on purpose.
`node examples/live-site/replay.mjs` prints the doors and trucks every hour and
a forecast at 2:00; `examples/browser/live-site.html` (`npm run demo`) shows
the door board and truck lists following the replayed feed, with the forecast
run again every half hour of the day. Every figure, name and code in it is
invented.
