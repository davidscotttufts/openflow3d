# Fleet write-back: VDA 5050 orders

`openflow3d/fleet-control` turns the simulation's dispatch decisions (or a
policy's) into [VDA 5050](https://github.com/VDA5050/VDA5050) orders and
instant actions, and publishes them over MQTT, behind a set of safety guards.
With it the loop closes: the simulation decides, vehicles drive, their state
comes back into the twin. **Experimental (v1.x).** It is off by default and a
dry run first.

## Safety first

> **Read this before using it with anything but a simulator.**
>
> - It is built and tested **only against simulated vehicles and a local test
>   broker** (the `SimulatedVda5050Vehicle` here, and a test-only broker in the
>   test suite). It has never moved a real vehicle.
> - Use it with **test fleet managers and simulators**. Using it on a real site
>   needs **the site owner's approval first**, and the **site's own safety
>   rules apply** (people, zones, procedures, sign-off).
> - It **does not replace the vehicles' own safety systems** (personnel
>   scanners, bumpers, emergency stops, speed limits in the vehicle) or the
>   site's fleet manager and traffic control. Its guards limit what it sends;
>   they cannot make a vehicle safe.
> - Nothing is published unless the host sets **both** `enabled: true` **and**
>   `mode: 'live'`. The default is a dry run: every message it would send is
>   written to the audit log and nothing goes out. The command line refuses
>   `--live` without `--i-understand-this-moves-real-vehicles`.

## What it sends

It follows the structure of the public VDA 5050 standard, **version 2.0**
(JSON over MQTT). Messages go to
`<interfaceName>/<majorVersion>/<manufacturer>/<serialNumber>/<topic>`
(default `uagv/v2/…`), at QoS 0.

| Topic | Direction | Fields used |
|---|---|---|
| `order` | sent | header (`headerId`, `timestamp`, `version` "2.0.0", `manufacturer`, `serialNumber`), `orderId`, `orderUpdateId`, `nodes` (`nodeId`, `sequenceId` even, `released`, `nodePosition` {`x`, `y`, `allowedDeviationXY`, `mapId`}, `actions`), `edges` (`edgeId`, `sequenceId` odd, `released`, `startNodeId`, `endNodeId`, `maxSpeed`, `actions`); actions (`actionType`, `actionId`, `blockingType`, `actionParameters`) of the types in `limits.actionTypes`, by default only `pick` and `drop` |
| `instantActions` | sent | header, `actions`: `cancelOrder`, `startPause`, `stopPause` |
| `state` | read | `headerId`, `orderId`, `lastNodeId`, `lastNodeSequenceId`, `nodeStates`, `actionStates`, `driving`, `operatingMode`, `agvPosition`, `errors` (`errorType`, `errorLevel`), `safetyState.eStop` |
| `connection` | read | `connectionState` |

Not used: `visualization` (the twin reads `state`, as `LiveFleet` already
does), `factsheet`, node and edge trajectories, corridors, and any action type
not in `limits.actionTypes`. An order handed to `sendOrder`, `newOrder` or
`updateOrder` with any other field (a `trajectory` or `corridor` on an edge,
`nodeDescription`, `zoneSetId`, …) or another action type is refused, not
stripped, and the audit log says which field: the geofence checks the straight
line between nodes, so a trajectory or corridor could take a vehicle where it
never looked. The message published is built from the checked fields only.
[schema/vda5050-order-subset.json](../schema/vda5050-order-subset.json)
is a JSON Schema of exactly what it sends. It is **a subset written from the
standard's structure, not the standard's own schema**, and is stricter in
places (every node has a position, every edge a `maxSpeed`, no other fields).
The tests check every message the closed loop publishes against it.

## The guards

`FleetController` is the only thing that publishes. Every request passes
these checks, in this order, and every message, sent or not, goes into
`controller.audit` (and `onAudit`) with the reason:

| Guard | What it does |
|---|---|
| Off by default | Publishes only with `enabled: true` and `mode: 'live'`. `mode: 'dry-run'` (the default) logs what it would send; `enabled: false` logs it as disabled. |
| Allow-list | `vehicles: [{ manufacturer, serialNumber }]`. No other vehicle is ever sent anything, and only these vehicles' states are read. |
| Stop switch | `stop(reason)` sends `startPause` and `cancelOrder` to every vehicle it has ordered and refuses every further order until the host calls `resume()`, which sends `stopPause` (the orders were cancelled, so the vehicles stand where they are). |
| Hold | A vehicle with an alarm (below) gets nothing that would move it until the host calls `clearHold(serial)`, which only works once its latest state is fresh and clean. |
| Fresh state | No order to a vehicle that has not reported a state, or whose last state is older than `watchdog.stateTimeout` (default 10 s). |
| Order shape | Sequence ids (nodes even, edges odd, counting up), one edge between each pair of nodes, the first node released, released nodes before the horizon. |
| Fields and actions | Only the fields listed under [What it sends](#what-it-sends) (no trajectories or corridors), `theta` within ±π, and only action types in `limits.actionTypes` (default `["pick", "drop"]`; `[]` allows none). Anything else refuses the order. |
| Order ids | A new order (`orderUpdateId` 0, a new `orderId`) only when the vehicle has finished the last (or, after a `cancelOrder` for it, reports no order and stands still: an order lost on the way is cleared that way); an update only with a higher `orderUpdateId`, starting at the last released node; never the same message twice. Order ids are never reused. |
| Length and horizon | `limits.maxNodes` (default 50) nodes in all and `limits.maxBaseNodes` (default 5) released. |
| Speed and edge length | Edges get `maxSpeed` = `limits.maxSpeed` (default 1.5 m/s) when they have none; faster edges, and edges longer than `limits.maxEdgeLength` (default 50 m), are refused. |
| Geofence | Every node, and every point along every edge (checked every 25 cm), must be inside one of the `geofence` polygons, on `mapId`. Required. |
| Rate limits | `limits.perVehicle` (default 10 messages in 10 s) and `limits.global` (default 50 in 10 s). |
| Approval | `confirm(request)`, if given, is asked for every order and update; anything but `true` (or an exception) refuses it. |
| No retries | A publish that fails is logged as failed, raises an alarm and holds the vehicle. It is never sent again; its ids are spent. |

The **watchdog** holds a vehicle and raises an alarm (`onAlarm`) when its
state stops for longer than `stateTimeout` (checked by `tick()`, which the host
calls each step, and at every order), when it reports an emergency stop
(`safetyState.eStop` not `NONE`), a FATAL error (or a WARNING with
`watchdog.warnings`), a rejected order (`orderError`, `orderUpdateError`,
`noRouteError`, `validationError`), a lost connection, or an operating mode
other than AUTOMATIC or SEMIAUTOMATIC. With `watchdog.stopAllOnAlarm` an alarm
on one vehicle stops them all. Each kind of alarm is raised once per hold
(until `clearHold`), however many states repeat it.

A state whose `headerId` is lower than the last (the vehicle restarted, or its
messages came out of order) is never dropped unread: it raises a `restarted`
alarm and holds the vehicle, its e-stop, errors and mode raise their own
alarms, and the controller takes the new numbering. `clearHold` then works as
usual, once the vehicle's state is fresh and clean; if the restarted vehicle no
longer reports the order it had, that order is forgotten, so a new one can be
sent. A state with the same `headerId` again is a repeat: its safety content
still raises alarms.

Messages that stop vehicles (`startPause`, `cancelOrder`) skip the rate
limits, the approval and the holds, never the allow-list or the mode.
`stopPause` lets a vehicle drive again, so it passes the same guards as an
order, also when `resume()` sends it: a vehicle without a fresh state, or over
the rate limits, stays paused (the result says why) until the host sends
`instantAction(serial, 'stopPause')`.

## From the simulation's decisions to orders

`FleetOrderBridge` watches a `Fleet`: when a simulated vehicle is sent
somewhere (a pickup, a drop-off, or to park), the vehicle with the same index
on the allow-list gets that trip. The route is the shortest path over the
fleet's lanes (one-way lanes kept), with a `pick` or `drop` action at its end.
A trip is a new order when the vehicle has finished its last one, else it is
added to the current order as an update. Nodes are released `baseNodes` at a
time (default `limits.maxBaseNodes`) as the vehicle's state shows it getting
on; the rest go as the horizon. Map coordinates are world x and −z (as
`vda5050Report` reads them back), plus `offset`. Call `update()` after each
step of the simulation and after the controller's `tick()`.

The bridge is one way to make decisions. A host with its own dispatcher, or a
policy, can call `newOrder`, `updateOrder` or `sendOrder` directly.

## Example

Everything here runs in one process: the simulation, an in-process broker
(`MemoryBroker`), two simulated vehicles, and a twin that mirrors their state
with `LiveFleet` and `vda5050Report`.

```ts run
import { Fleet, LiveFleet, Simulation, Sink, vda5050Report, vda5050Topic, vec3 } from 'openflow3d';
import { FleetController, FleetOrderBridge, MemoryBroker, SimulatedVda5050Vehicle } from 'openflow3d/fleet-control';

// The model: a loop between a pickup and a drop-off 20 m apart (invented figures).
const sim = new Simulation({ seed: 1, dt: 0.1 });
const fleet = new Fleet(sim, {
  id: 'amrs', vehicles: 2, speed: 1.2, handlingTime: 3,
  waypoints: { a: vec3(0, 0, 0), b: vec3(10, 0, 0), c: vec3(20, 0, 0), d: vec3(10, 0, 4), h1: vec3(8, 0, -3), h2: vec3(12, 0, -3) },
  lanes: [['a', 'b'], ['b', 'c'], ['c', 'd'], ['d', 'a'], ['b', 'h1'], ['b', 'h2']],
  homes: ['h1', 'h2'],
});
const out = new Sink(sim, { id: 'out' });
const pickup = fleet.addPickup({ id: 'pick', at: 'a', capacity: 50 });
fleet.addDropoff({ id: 'drop', at: 'c', output: out });
for (let i = 0; i < 6; i++) pickup.accept(sim.createLoad({ kind: 'tote', dest: 'out' }));

// The broker, the controller (live, but only to these simulated vehicles), and the bridge.
const broker = new MemoryBroker({ autoFlush: false });
const serials = ['sim-1', 'sim-2'];
const controller = new FleetController({
  transport: broker.client(),
  enabled: true,
  mode: 'live',
  vehicles: serials.map((serialNumber) => ({ manufacturer: 'examplefleet', serialNumber })),
  mapId: 'demo-hall',
  geofence: [{ id: 'hall', polygon: [[-2, -6], [22, -6], [22, 6], [-2, 6]] }],
  limits: { maxSpeed: 1.2 },
  now: () => sim.time,
  onAlarm: (a) => console.log('alarm', a.serialNumber, a.kind, a.text),
});
const bridge = new FleetOrderBridge(fleet, controller, { vehicles: serials });
const vehicles = serials.map((serialNumber, i) => {
  const at = fleet.vehicles[i]!.node;
  const p = bridge.mapPosition(at);
  return new SimulatedVda5050Vehicle({ transport: broker.client(), manufacturer: 'examplefleet', serialNumber, mapId: 'demo-hall', start: { x: p.x, y: p.y, nodeId: fleet.waypointIds[at] }, speed: 1.2, handlingTime: 3 });
});

// The twin: what the vehicles report.
const twin = new Simulation({ seed: 1 });
const mirror = new LiveFleet(twin, { id: 'mirror' });
broker.client().subscribe([vda5050Topic()], (_topic, payload) => {
  const r = vda5050Report(payload as Parameters<typeof vda5050Report>[0]);
  if (r) mirror.report(r);
});

for (let t = 0; t < 600; t += 0.5) {
  sim.run(0.5);
  for (const v of vehicles) v.step(sim.time);
  broker.flush();
  controller.tick();
  bridge.update();
  broker.flush();
  twin.run(0.5);
}
controller.stop('end of the example');
broker.flush();

const delivered = vehicles.reduce((s, v) => s + v.delivered, 0);
console.log(`model delivered ${sim.metrics.count('out.consumed')}, simulated vehicles ${delivered}`);
console.log(`messages: ${controller.audit.filter((a) => a.outcome === 'sent').length} sent, alarms: ${controller.alarms.length}`);
console.log(mirror.vehicles.map((v) => `${v.id} at x ${v.pos.x.toFixed(1)}`).join(', '));
if (delivered !== 6) throw new Error(`expected 6 loads delivered by the simulated vehicles, got ${delivered}`);
```

## From the command line

```sh
npm run build
# A dry run (the default): nothing is published; -o keeps every message it would send.
node bin/openflow3d.mjs fleet-control examples/scenarios/distribution-centre.json \
  --broker memory --vehicles examples/fleet-control/allow.json --duration 1800 -o audit.jsonl
# The closed loop in this process, with simulated vehicles:
node bin/openflow3d.mjs fleet-control examples/scenarios/distribution-centre.json \
  --broker memory --vehicles examples/fleet-control/allow.json --duration 1800 \
  --live --i-understand-this-moves-real-vehicles
```

`--broker ws://host:port` talks to a broker over MQTT on WebSocket (a local
test broker, a test fleet manager or a simulator); add `--simulate` to run the
simulated vehicles on that broker too. It always prints the safety summary
first, and refuses `--live` without `--i-understand-this-moves-real-vehicles`.
At the end, or on Ctrl-C, it calls the stop switch. With a ws:// broker
the simulation follows the wall clock (`--speed` times faster); the watchdog
counts simulated seconds, so a high `--speed` with a slow broker trips it.

The vehicle file (`examples/fleet-control/allow.json`) holds:
`fleetControl` (1), `fleet` (the scenario's fleet id, if it has more than
one), `mapId`, `vehicles` (the allow-list, in the order of the simulated
vehicles), `geofence`, and optionally `limits`, `watchdog`, `interfaceName`,
`majorVersion`, `offset` and `baseNodes`. The manufacturer and serial numbers
in the example are invented.

[examples/browser/fleet-control.html](../examples/browser/fleet-control.html)
shows the same loop in 3D, in the page, with buttons for the stop switch and a
vehicle's emergency stop.

## What it does not do

- It does not do traffic control between vehicles. The simulation's fleet
  plans with its own traffic rules; the orders carry the routes, not the
  reservations. A real fleet manager or the vehicles must keep them apart.
- The simulated vehicle drives in straight lines between nodes, at constant
  speed, with no traffic control and no safety system of its own; on
  `cancelOrder` it stops where it is (a real vehicle may go on to the next
  node). It is not a model of any real vehicle.
- After a stop, trips cancelled with the orders are not sent again; the next
  decisions are.
- It speaks MQTT 3.1.1 at QoS 0 over WebSocket, does not reconnect by itself
  and never queues: while not connected, publishing fails and the vehicle is
  held.
- `visualization` and `factsheet` are not used, nor any action other than
  those in `limits.actionTypes` (by default pick and drop) and the instant
  actions cancelOrder, startPause and stopPause.

## API

| Export | What it is |
|---|---|
| `FleetController` | The guarded sender: `sendOrder`, `newOrder`, `updateOrder`, `instantAction`, `stop`, `resume`, `tick`, `clearHold`, `handleMessage`, `idle`, `vehicle`, `audit`, `alarms`, `safetySummary` |
| `FleetOrderBridge` | A `Fleet`'s decisions to orders: `update`, `mapPosition`, `counts` |
| `SimulatedVda5050Vehicle` | A simulated vehicle for tests and examples: `step(now)`, `setEmergencyStop`, `setSilent`, `setManual`, `setError`, `delivered` |
| `MemoryBroker` | An in-process broker: `client()`, `flush()`, `log` |
| `connectVda5050Mqtt` | MQTT 3.1.1 over WebSocket that can publish and subscribe (`ready`, `open`, `publish`, `subscribe`, `close`) |
| `orderBodyProblems`, `vda5050ControlTopic`, `parseVda5050Topic`, `insidePolygon`, `topicMatches`, `mqttPublish`, `readMqttPacket` | The helpers they use |
| `Vda5050Order`, `Vda5050InstantActions`, `Vda5050VehicleState`, … | The message types |
