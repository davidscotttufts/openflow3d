# Lesson 9: Live data

**Goal:** show what is really happening on the floor in the same scene as the
model, and know that bad messages are counted, not thrown.

Live data comes in three kinds, each with its own page:

- **Vehicles** reporting positions over VDA 5050 (the open AGV/AMR interface),
  MQTT or a WebSocket: `LiveFleet` ([live data](../live.md)).
- **Conveyors, machines and stations** reported by PLCs: `LiveConveyor`, in
  mirror mode (the model follows the plant) or shadow mode (alarms when they
  differ) ([live conveyor](../live-conveyor.md); read them over Modbus TCP or
  OPC UA with [live bridges](../live-bridges.md)).
- **Trucks, orders and shifts** from a warehouse's own systems: `LiveSite`
  ([a live site](../live-site.md)).

## Vehicles over VDA 5050

The messages below are invented VDA 5050 `state` messages, as an MQTT broker
would deliver them (in a page, `connectMqtt` passes each to `onMessage`).

```ts run
import { LiveFleet, Simulation, vda5050Report, type Vda5050State } from 'openflow3d';

const sim = new Simulation({ seed: 1 });
const amrs = new LiveFleet(sim, { id: 'amrs', kind: 'amr' }); // before the view is built
const state = (headerId: number, serial: string, x: number, y: number, extra: Partial<Vda5050State> = {}): Vda5050State => ({
  headerId,
  manufacturer: 'demo',
  serialNumber: serial,
  driving: true,
  agvPosition: { x, y, theta: 0, mapId: 'hall1', positionInitialized: true },
  batteryState: { batteryCharge: 80 },
  ...extra,
});
const messages = [
  state(1, 'amr-1', 2, 3),
  state(1, 'amr-2', 10, 4),
  state(2, 'amr-1', 3, 3),
  state(1, 'amr-1', 1, 3), // older than the last one heard from amr-1: out of order
  state(3, 'amr-2', 11, 4, { errors: [{ errorType: 'bumper', errorLevel: 'FATAL' }] }),
  state(1, 'amr-3', 0, 0, { agvPosition: { x: 0, y: 0, theta: 0, mapId: 'yard' } }), // another map: ignored
];
for (const msg of messages) {
  const r = vda5050Report(msg, { mapId: 'hall1', origin: { x: 0, y: 0, rotation: 0 } });
  if (r) amrs.report(r);
}
sim.run(1);
for (const v of amrs.vehicles) console.log(v.id, v.error ?? 'ok', v.battery);
console.log('out of order:', sim.metrics.count('amrs.outOfOrder'));
// demo/amr-1 ok 80 · demo/amr-2 bumper 80 · out of order: 1
```

Map y becomes world −z (the scene is y-up), and a vehicle not heard from for
10 s turns grey, then drops out after 120 s. A malformed report increments
`amrs.invalid`; nothing a broker sends can throw into your page.

## Exercise

How many vehicles does the fleet show, which one has a fault, and how many
messages were dropped as out of order?

<details>
<summary>Answer</summary>

**Two vehicles** (`demo/amr-1` and `demo/amr-2`; `amr-3` is on another map,
so `vda5050Report` returns null for it), **`demo/amr-2` has a fault** (a FATAL
error, shown with a red beacon), and **one message was dropped** as out of
order (`amrs.outOfOrder` is 1). Check it:

```ts run
const faulted = amrs.vehicles.filter((v) => v.error).map((v) => v.id);
console.log(amrs.vehicles.length, faulted, sim.metrics.count('amrs.outOfOrder')); // 2 [ 'demo/amr-2' ] 1
if (amrs.vehicles.length !== 2 || faulted.join() !== 'demo/amr-2' || sim.metrics.count('amrs.outOfOrder') !== 1) throw new Error('unexpected fleet');
```

</details>

Read more: [live data](../live.md), [live conveyor and PLC states](../live-conveyor.md),
[fleet write-back](../fleet-control.md) (orders the other way, to vehicles).

Next: [Lesson 10: The assistant tools](10-assistant-tools.md)
