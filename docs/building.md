# Building systems and rules

`openflow3d/building` watches a building's own systems beside the flow: dock
doors, heating and cooling, lighting, the weather outside, and anything else
that reports a state or a number. Rules in a small JSON language say when
something is wrong, including conditions that must hold for a while, such as
"dock door 3 open for more than 10 minutes while zone 2 is heating". Each alert
records when it started and ended, and the energy, CO₂ and cost it wasted.

- **A building file** ([`schema/building-v1.json`](../schema/building-v1.json)):
  sensors (kind, name, position, named states or a unit) and rules.
- **Rules over time:** each condition is checked at every reading and at the
  exact second a timed condition comes due, so an alert starts at the same time
  whether readings come every second or every ten minutes. The same readings
  always give the same alerts.
- **Readings from anywhere:** a checked JSON message
  ([`schema/building-readings-v1.json`](../schema/building-readings-v1.json)),
  any callback (MQTT, the Modbus and OPC UA bridges of `openflow3d/live`), or a
  simulation's clock.
- **Cost of an alert:** a rule's `wasteKW` (the power it wastes while it
  stands) gives kWh, and with your grid's carbon intensity and price, kg CO₂
  and cost, the same figures `openflow3d/energy` takes.
- **Markers** (`openflow3d/building/three`): sensors in the 3D view coloured by
  state, ringed while one of their rules has an alert standing.

The module is experimental (v1.x): it may change in a minor release, with a
CHANGELOG note. It is not part of `openflow3d.js` or any page bundle, and the
scenario format is unchanged.

## A rule

```ts run
import { BuildingRules, validateBuilding, type BuildingFile } from 'openflow3d/building';

const building: BuildingFile = {
  building: 1,
  name: 'Invented hall',
  sensors: {
    d3: { kind: 'door', name: 'Dock door 3', states: ['open', 'closed'], position: [40, 0, 6] },
    zone2: { kind: 'heating', name: 'Zone 2 heating', states: ['on', 'off'] },
    outside: { kind: 'weather', name: 'Outside', unit: '°C' },
  },
  rules: [
    {
      id: 'door-open-heating',
      name: 'Door left open while heating',
      when: { all: [{ for: 600, when: { sensor: 'd3', is: 'open' } }, { sensor: 'zone2', is: 'on' }] },
      alert: { level: 'warning', text: 'Dock door 3 has been open 10 minutes with zone 2 heating' },
      wasteKW: 18, // an assumption for this example: measure or estimate your own
    },
  ],
};
console.log(validateBuilding(building)); // []

const rules = new BuildingRules(building, { carbon: 200, price: 0.25 }); // g CO₂ per kWh and price per kWh: invented here
rules.onAlert((a, change) => console.log(change, a.rule, a.from, a.to ?? ''));

rules.reading('zone2', 0, 'on');
rules.reading('d3', 0, 'open');
rules.reading('d3', 1800, 'closed');
// start door-open-heating 600
// end door-open-heating 600 1800

console.log(rules.pastAlerts()[0]);
// { rule: 'door-open-heating', level: 'warning', text: '…', from: 600, to: 1800, seconds: 1200, kWh: 6, kgCO2: 1.2, cost: 1.5 }
```

## The condition language

| Condition | Holds when |
|---|---|
| `{ "sensor": "d3", "is": "open" }` | the sensor's latest value is that state, number or true/false |
| `{ "sensor": "outside", "above": 25 }` | its latest number is above 25 (not equal) |
| `{ "sensor": "outside", "below": 5 }` | its latest number is below 5 |
| `{ "all": [ … ] }` | every condition in the list holds |
| `{ "any": [ … ] }` | at least one holds |
| `{ "not": … }` | the condition does not hold |
| `{ "for": 600, "when": … }` | the condition has held for 600 seconds without a break |

A sensor with no reading yet makes its tests false. A `for` starts its timer
the moment its condition starts holding and resets when it stops, so a door
that closes for a second starts its 10 minutes again; it holds from the second
the time is up (at exactly 600 s, not 601). Conditions nest up to 12 deep.

A sensor with `states` only takes those states: anything else is refused and
counted, as are readings for unknown sensors and readings older than the last.

## Readings

<!-- ts-prelude
import type { Simulation } from 'openflow3d';
import type { BuildingFile, BuildingRules } from 'openflow3d/building';
import type { FlowView } from 'openflow3d/three';
declare const building: BuildingFile; // as in the example above
declare const rules: BuildingRules;
declare const sim: Simulation;
declare const view: FlowView;
-->

```ts
// From a message (MQTT, WebSocket, a file):
rules.apply({ buildingReadings: 1, source: 'bms', seq: 7, readings: [{ sensor: 'd3', t: 3600, value: 'open' }] });

// From any bridge or callback, with the site's clock in seconds:
rules.reading('outside', 3600, 3.5);

// Move the clock on without a reading, so timed conditions come due:
rules.advance(4200);

// Or follow a simulation (before running it):
rules.watch(sim);
```

`rules.results`, `rules.dropped` and `rules.reasons` count and explain what was
refused, as for the other live feeds. `activeAlerts()` gives the alerts standing
now, with their time and cost so far; `pastAlerts()` the last 1000 that ended
(`keep` changes that). Readings with the same time in one message are taken
together, so their order in it doesn't matter. `resetSource(source)` takes a
feed's messages again after it restarts its numbers.

## Markers

```ts
import { SensorMarkers, sensorsOf } from 'openflow3d/building/three';

const markers = new SensorMarkers(building);
view.scene.add(markers.group);
rules.onAlert(() => {
  // A sensor in several alerts shows the most serious.
  const rank = { info: 0, warning: 1, critical: 2 } as const;
  const at: Record<string, 'info' | 'warning' | 'critical'> = {};
  for (const a of rules.activeAlerts()) {
    const rule = building.rules.find((r) => r.id === a.rule)!;
    for (const s of sensorsOf(rule.when)) if (!at[s] || rank[a.level] > rank[at[s]]) at[s] = a.level;
  }
  markers.setAlerts(at);
});
```

Only sensors with a `position` get a marker. `setValue` colours one by its
latest value: on, open or running in orange, off or closed in grey, numbers in
blue.
