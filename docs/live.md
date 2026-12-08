# Live data: VDA 5050, MQTT and WebSocket

A view can show what is really happening: vehicles reporting over **VDA 5050**
(the open AGV/AMR interface), or anything else that sends positions over MQTT
or a WebSocket, drawn in the same scene as modelled equipment.

```ts
import { LiveFleet, connectMqtt, vda5050Report, vda5050Topic } from 'openflow3d';

const amrs = new LiveFleet(sim, { id: 'amrs', kind: 'amr' }); // before the FlowView is built
const conn = connectMqtt('wss://broker.example.com/mqtt', {
  topics: [vda5050Topic()],                     // uagv/v2/+/+/state
  onMessage: (_topic, msg) => {
    const r = vda5050Report(msg as never, { mapId: 'hall1', origin: { x: 0, y: 0, rotation: 0 } });
    if (r) amrs.report(r);
  },
  onStatus: (s, detail) => console.log('broker', s, detail ?? ''),
});
```

- **LiveFleet** shows vehicles at their reported positions, eased between
  messages; faults get a red beacon, loaded vehicles carry a load, and vehicles
  not heard from for `staleAfter` seconds (default 10) turn grey, then drop out
  after `dropAfter` (120).
- **vda5050Report** reads a VDA 5050 v2 `state` message: `agvPosition`
  (map y becomes world −z; theta counter-clockwise), `driving`, `loads`,
  `batteryState`, and `errors` (FATAL as a fault; `warnings: true` adds
  WARNING). `origin` places the vehicle map in the scene. Order, last node,
  mode and charging go in `info` for an inspector.
- **connectMqtt** is a small read-only MQTT 3.1.1 client over WebSocket (QoS 0
  subscriptions, keep-alive, reconnects), with no dependencies. Brokers need
  WebSocket listeners for browsers (Mosquitto `listener 9001` +
  `protocol websockets`; EMQX and HiveMQ have them by default). Put credentials
  in `username`/`password` only for a broker meant to be reached from the browser.
- **connectWebSocket** takes one JSON message per frame from any server: send
  `VehicleReport`s (`{ id, x, z, yaw, driving, loaded, error, battery }`)
  straight to `LiveFleet.report`.

The view keeps running the simulation clock while live, so modelled equipment
and live vehicles can share a scene: a live fleet in a modelled building, or the
plan running next to what is happening.
