# Equipment records

A scenario's speeds, cycle times and failure rates have to come from somewhere. An **equipment record**
writes down how one piece of equipment behaves, once, with where the figures come from. `openflow3d equip`
sets scenario nodes from records and notes which record each node took, so a [proof](proof.md) can say
which figures are measured, which come from a data sheet and which are estimates.

The records are **OpenEBF** records: the Open Equipment Behaviour Format, a simulator-neutral format with
its own specification. A record names no simulator. openflow3d is one reader of the format; the table
below is its binding.

```sh
openflow3d equip --list
openflow3d equip plant.json --use "main*=generic.conveyor.belt-transport,pack*=generic.station.manual-pack" -o plant-equipped.json
openflow3d prove plant-equipped.json -o plant.proof.json
```

`--use` maps node ids to record ids; an id ending in `*` takes every node of the record's type whose id
starts that way. `--equipment` names your own library: a JSON file of records or a folder of record files.
Without it, the generic library that ships with openflow3d is used.

## In a page

`openflow3d build` puts the records a scenario names in the page. Click a conveyor, a station or other
equipment set from a record, and a card shows the record: its name, id and version, each behaviour value,
its failures, where its figures come from, and whether it is still the record the scenario was set from
(by its digest). Records come from `--equipment`, else the generic library; a note whose record is not in
the library is a warning. The MCP tool `build_scene_page` does the same, with its `library` argument.

## For assistants (MCP)

| Tool | Does |
|---|---|
| `list_equipment` | Lists the records in a library (default: the generic library), by `class`; `ids` returns records in full with their digests |
| `apply_equipment` | Sets nodes from records (`uses`: node id or `prefix*` → record id) and returns the new scenario and the values it changed; nothing is written |
| `prove_scenario`, `build_scene_page` | Take `library` for a scenario set from records, so the proof checks them and the page shows them |

A `library` is a `.json` file under the server's working folder holding one record, a list, or
`{ "records": [...] }`. Every record in it must be valid. `validateEquipment` checks the values too, not only
their shape: each behaviour value gets the scenario validator's check of the node field it sets (`speed: -1`
or `speed: "fast"` is refused), failure `mtbf` and `mttr` must be distributions that never draw below 0, and a
value outside the record's own `validity` range is refused. The message names the record's field.

## A record

```json
{
  "openebf": "0.1",
  "id": "generic.conveyor.roller-accumulating",
  "version": "0.1.0",
  "name": "Accumulating roller conveyor",
  "class": "conveyor",
  "behaviour": { "speed": 0.5, "accumulation": "accumulating", "minGap": 0.05, "routing": { "whenBlocked": "wait", "mergeRule": "first-come" } },
  "failures": [{ "mtbf": { "distribution": "exponential", "mean": 720000 }, "mttr": { "distribution": "uniform", "min": 300, "max": 1200 } }],
  "basis": { "source": "Generic planning figure…", "confidence": "estimate" },
  "validity": { "speed": [0.1, 1.5] }
}
```

Units are SI and fixed: seconds, metres, metres per second. `basis.confidence` is `measured`, `datasheet`
or `estimate`, and every record must say where its figures come from.

**The generic library holds planning estimates, not vendor data.** Use it to get a first model running, and
replace each record with data-sheet or measured figures before a decision rests on the result. A proof
counts the estimates it relied on.

## What applying a record does

- The record's behaviour replaces the node's own values for those fields.
- Its failures are added, unless the scenario already has a failure for that target.
- The scenario's `equipment` list notes the node, the record id, its version and its digest.

Applying the same records again changes nothing. The build does not read the `equipment` list: the values
are in the nodes, so a scenario runs the same with or without the library to hand.

A proof made with the library checks each note: the record is unchanged, the node still has its values (a
different value is reported as an override), and numeric values are inside the record's validity range.

## The openflow3d binding

| OpenEBF class | Scenario node | Parameters → node fields |
|---|---|---|
| `conveyor` | `track` | `speed`, `minGap` → `spacing`, `width`, `routing.whenBlocked` → `policy`, `routing.mergeRule` → `mergePolicy` |
| `station` | `station` | `cycleTime` → `processTime`, `places` → `capacity`, `operation` → `operator` |
| `goods-to-person-station` | `workstation` | `pickTime`, `orderPositions` → `orderPorts`, `sourcePositions` → `sourcePorts`, `operation` → `operator` |
| `shuttle-aisle` | `aisle` | `shuttle.*` and `lift.*` (`acceleration` → `accel`), `lift.loadsPerTrip` → `liftLoads`, `lifts`, `storageDepth` → `depth`, `bufferPlacesPerLevel` → `bufferCapacity` |
| `vehicle` | `fleet` | `vehicleType` → `kind`, `speed`, `handlingTime`, `trafficControl` → `traffic` |
| `loop-sorter` | `sorter` | `sorterType` → `style`, `speed`, `carrierPitch` → `pitch`, `routing.maxRecirculations` → `maxLaps` (the same count: a load whose chute stays full goes round again that many times, then to the reject chute) |
| `palletizer` | `palletizer` | `cycleTime`, `casesPerLayer` → `perLayer`, `layers` |
| `depalletizer` | `depalletizer` | `cycleTime` |
| `dock-door` | `dock` | `handlingTime`, `manoeuvreTime` → `maneuverTime`, `maxDwell` |
| `crew` | `crew` | `walkSpeed` → `speed`, `breaks`, `fatiguePerHour` → `fatigue` |
| `stacker-crane` | `stacker` | `travelSpeed`, `liftSpeed`, `handlingTime`, `bays`, `levels`, `bayPitch`, `levelHeight`, `storageAssignment` → `assignment`, `dualCommand` → `dual` |
| `cube-grid-storage` | `cubegrid` | `robots`, `robot.speed` → `speed`, `robot.handlingTime` → `handleTime`, `columns`, `rows`, `stackDepth` → `depth`, `cellSize`, `binHeight` |
| `tugger-train` | `tugger` | `speed`, `trains`, `trailers`, `trailerCapacity`, `stopDwell` → `dwell`, `departure`, `departureInterval` → `interval` |

The last three are the nodes of `openflow3d/equipment-extra` (experimental): import that entry before applying
such records or checking their values against the node (without it, `validateEquipment` checks the record's shape
only, and a scenario with those nodes does not read).

A value openflow3d cannot represent is refused with a message, never dropped: every track accumulates, so
a `non-accumulating` conveyor record is an error.

In code: `applyEquipment`, `equipmentConformance`, `validateEquipment` and `equipmentDigest` from
`openflow3d/data`.

## Records from a scenario

`equipmentRecords(scenario, { prefix?, basis?, version? })` goes the other way: one record for each node of a class
above, holding only the figures the node sets (a field left to its default is left out) and its own failures, and
the `uses` that set the nodes from them again, so `applyEquipment(scenario, records, uses)` changes no value. Record
ids are `<prefix>.<class>.<node id>` (default prefix `scenario`); `basis` defaults to
`{ source: "scenario <name>", confidence: "estimate" }`: say where the figures really come from before sharing
them. A node that sets none of its class's figures, or one OpenEBF has no form for (a `gamma` distribution, say),
is listed in `skipped` with the reason.

```js
import { equipmentRecords } from 'openflow3d/data';
const { records, uses, skipped } = equipmentRecords(scenario, { prefix: 'site', basis: { source: 'site survey 2026', confidence: 'measured' } });
```

## Records in other systems

`openflow3d export-aas` writes records as an Asset Administration Shell environment (AAS 3.0 JSON) for AAS
servers, `openflow3d export-ngsi-ld` as NGSI-LD entities for context brokers, and `import-aas` and
`import-ngsi-ld` read them back, unchanged. See [equipment records as AAS and NGSI-LD](interop.md).
