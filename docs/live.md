# Live data: VDA 5050, MQTT and WebSocket

A view can show what is really happening: vehicles reporting over **VDA 5050**
(the open AGV/AMR interface), or anything else that sends positions over MQTT
or a WebSocket, drawn in the same scene as modelled equipment. For conveyors,
machines and stations reported by PLCs, see
[live conveyor and PLC states](live-conveyor.md) (`LiveConveyor`), and
[live bridges](live-bridges.md) to read them over Modbus TCP, OPC UA PubSub or an OPC UA client. For trucks,
orders, tasks, stock and shifts from a warehouse, yard or labour system, see
[a live site](live-site.md) (`LiveSite`).
To send orders the other way, from the simulation to vehicles, see
[fleet write-back](fleet-control.md) (`openflow3d/fleet-control`).

<!-- ts-prelude
import type { Simulation } from 'openflow3d';
declare const sim: Simulation;
-->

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
  after `dropAfter` (120). Bad input is dropped and counted, never thrown:
  `<id>.outOfOrder` (a report's `seq`, the VDA 5050 `headerId`, is not above
  the vehicle's last one; a fall of more than 1000 counts as a restart),
  `<id>.invalid` (not an object, no `id`, position or yaw not finite, `driving`
  or `loaded` not true or false, `info` not an object, `error` not a string
  or null, or `seq` not a finite number) and `<id>.dropped` (a new vehicle
  over `max`, default 64). A report more than 5 m from the shown position is a
  relocation: the vehicle is shown there at once, not eased.
- **vda5050Report** reads a VDA 5050 v2 `state` message: `agvPosition`
  (map y becomes world −z; theta counter-clockwise), `driving`, `loads`,
  `batteryState`, and `errors` (FATAL as a fault; `warnings: true` adds
  WARNING). `origin` places the vehicle map in the scene: `x` and `y` in
  metres, `rotation` in degrees (not radians). With `mapId` set,
  messages on another map or with no `mapId` are ignored; a non-finite `theta`
  is ignored too. The vehicle's id is `<manufacturer>/<serialNumber>`; a
  message without a `serialNumber` gives null (vehicles without one could not
  be told apart). Order, last node,
  mode and charging go in `info` for an inspector.
- **connectMqtt** is a small read-only MQTT 3.1.1 client over WebSocket (QoS 0
  subscriptions, keep-alive, reconnects), with no dependencies. `keepAlive` is
  whole seconds from 0 to 65535 (default 30); 0 turns keep-alive off, so no
  PINGREQ is sent, as MQTT 3.1.1 defines. A PINGREQ goes out every half
  `keepAlive`; if the broker has sent nothing by the time the next one is due,
  `onStatus` reports `error` ("no answer from the broker for 15 s") and the
  connection is closed and reconnected. Brokers need
  WebSocket listeners for browsers (Mosquitto `listener 9001` +
  `protocol websockets`; EMQX and HiveMQ have them by default). Put credentials
  in `username`/`password` only for a broker meant to be reached from the browser
  (a password needs a username). If the broker refuses the connection (bad
  credentials, CONNACK code ≠ 0) it reports `error` and stops reconnecting. If
  it refuses a subscription (SUBACK code 0x80) it reports `error` naming the
  topics; when it refuses every topic, nothing can arrive, so it also closes
  and stops reconnecting. A topic, client id, username or password over 65535
  bytes of UTF-8 (the most an MQTT string holds) throws when you connect. A
  corrupt packet is reported through `onStatus` and the stream starts afresh;
  a packet declaring more than 16 MiB is reported and the connection closed
  (and reconnected), rather than buffering everything after it.
  An error thrown by your `onMessage` is caught and reported through
  `onStatus` as `'error'`, and later messages are still delivered (WebSocket
  and MQTT). A connection's `open` is true while connected; for MQTT that is
  once the broker has accepted the connection (CONNACK), not when the socket
  opens. A second CONNACK on the same connection is ignored: it does not
  subscribe again or start another keep-alive timer.
- A vehicle id may be a string or a number; `1` and `"1"` are the same vehicle,
  shown with the id `"1"`.
- Options are checked when you create things, and a bad one throws at once
  naming it: a `LiveFleet` needs an `id`, and `max` (a whole number),
  `staleAfter`, `dropAfter` and `smoothing` must be greater than 0;
  connections need a `url`, an `onMessage` function, `reconnect` 0 or more,
  and for MQTT a non-empty `topics` list. A misspelt option (`stalAfter`,
  `reconect`, `keepalive`) throws naming it, with "did you mean", rather than
  falling back to the default. `vda5050Report` takes only `mapId`,
  `origin` (`x`, `y`, `rotation`) and `warnings`: a misspelt option such as
  `mapid` throws, rather than silently showing vehicles from every map, and so
  does `mapId: ''`. `vda5050Topic` takes only `interfaceName`, `majorVersion`,
  `manufacturer`, `serialNumber` and `topic`: a misspelt key such as `serial`
  throws, rather than subscribing to every vehicle. In
  `vda5050Report`, `errors` or
  `loads` that are not lists and a battery charge that is not a number from 0
  to 100 are ignored rather than thrown on (`LiveFleet.report` shows such a
  charge as unknown, `null`).
- **connectWebSocket** takes one JSON message per frame from any server: send
  `VehicleReport`s (`{ id, x, z, yaw, driving, loaded, error, battery }`)
  straight to `LiveFleet.report`.

The view keeps running the simulation clock while live, so modelled equipment
and live vehicles can share a scene: a live fleet in a modelled building, or the
plan running next to what is happening.
