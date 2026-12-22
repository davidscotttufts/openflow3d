# Equipment records as AAS and NGSI-LD

[Equipment records](equipment-records.md) say how a piece of equipment behaves: its speeds, cycle times,
capacities and failures, and where those figures come from. `openflow3d/interop` writes them in two formats
that other systems read, and reads them back:

- an **Asset Administration Shell** (AAS) environment, in the JSON serialisation of the AAS metamodel
  version 3.0, for AAS servers and digital-twin tools;
- **NGSI-LD** entities, for context brokers. A scenario's nodes and what each leads into can be written as
  NGSI-LD too.

A record written and read back is the same record, field for field (the tests check this for every record in
the generic library). `openflow3d/interop` has no DOM, so it runs in Node and in a page. It is experimental
(v1.x): it may change in a minor release, with a CHANGELOG note.

```sh
openflow3d export-aas -o equipment.aas.json             # the generic library
openflow3d export-aas my-records.json -o mine.aas.json  # your own records file
openflow3d export-aas plant-equipped.json               # the records a scenario was set from (stdout)
openflow3d import-aas equipment.aas.json -o records.json

openflow3d export-ngsi-ld plant-equipped.json --scenario-id plant-1 -o plant.ngsi-ld.json
openflow3d import-ngsi-ld plant.ngsi-ld.json -o records.json
```

The input is a records file (a list, `{ "records": [...] }` or one record), a scenario, or nothing (then
the library: `--equipment`, else the generic library). For a scenario, the records are those its `equipment`
notes name, taken from `--equipment` or the generic library (see `openflow3d equip`). Without `-o`, the JSON
goes to stdout. The import commands write a library file that `equip`, `prove` and `build` take with
`--equipment`.

## In code

```ts run
import { fromAas, fromNgsiLd, toAas, toNgsiLd, validateAas, validateNgsiLd } from 'openflow3d/interop';
import type { EquipmentRecord } from 'openflow3d/data';

const record: EquipmentRecord = {
  openebf: '0.1',
  id: 'example.conveyor.roller',
  version: '1.0.0',
  name: 'Accumulating roller conveyor',
  class: 'conveyor',
  behaviour: { speed: 0.5, accumulation: 'accumulating', minGap: 0.05, routing: { whenBlocked: 'wait', mergeRule: 'first-come' } },
  failures: [{ mtbf: { distribution: 'exponential', mean: 720000 }, mttr: { distribution: 'uniform', min: 300, max: 1200 } }],
  basis: { source: 'Assumed figures for this example', confidence: 'estimate' },
  validity: { speed: [0.1, 1.5] },
};

// AAS: one shell, an Identification and a TechnicalData submodel, and the units.
const env = toAas([record], { idBase: 'https://example.com/equipment/' });
console.log(env.assetAdministrationShells[0]!.id); // https://example.com/equipment/example.conveyor.roller/1.0.0/aas
console.log(validateAas(env)); // []
const text = JSON.stringify(env, null, 2); // the same records give the same bytes
const back = fromAas(text);
if (JSON.stringify(back) !== JSON.stringify([record])) throw new Error('AAS round trip changed the record');

// NGSI-LD: one entity per record.
const entities = toNgsiLd([record]);
console.log(entities[0]!.id, entities[0]!.speed); // urn:ngsi-ld:EquipmentRecord:example.conveyor.roller:1.0.0 { type: 'Property', value: 0.5, unitCode: 'MTS' }
console.log(validateNgsiLd(entities)); // []
if (JSON.stringify(fromNgsiLd(entities)) !== JSON.stringify([record])) throw new Error('NGSI-LD round trip changed the record');

// A scenario's nodes and connections.
const line = {
  version: 1 as const,
  name: 'Pack line',
  nodes: [
    { type: 'source' as const, id: 'in', output: 'belt', rate: 300 },
    { type: 'track' as const, id: 'belt', path: { start: [0, 0.8, 0] as [number, number, number], segments: [{ straight: 12 }] }, speed: 0.5, exits: ['pack'] },
    { type: 'station' as const, id: 'pack', position: [13, 0.8, 0] as [number, number, number], processTime: 10, output: 'out' },
    { type: 'sink' as const, id: 'out' },
  ],
};
const nodes = toNgsiLd(line);
console.log(nodes.map((e) => e.id)); // urn:ngsi-ld:FlowScenario:pack-line, urn:ngsi-ld:Source:pack-line:in, …
console.log(nodes[2]!.connectsTo); // { type: 'Relationship', object: 'urn:ngsi-ld:Station:pack-line:pack', via: { type: 'Property', value: 'exits' } }
```

| Function | Does |
|---|---|
| `toAas(records, { idBase? })` | Records (a list, `{ records }` or one) as an AAS environment `{ assetAdministrationShells, submodels, conceptDescriptions }`. Each record must pass `validateEquipment`; an id and version may appear once. A character AAS 3.0 does not allow in a string (a control character other than tab, newline and carriage return) is written as U+FFFD, as `toXes` does |
| `fromAas(env)` | The records in an environment (an object or its JSON text). Shells that are not openflow3d records are left alone. Errors name the element's JSON path and idShort path |
| `validateAas(env)` | The structure check below, and no string with a character AAS 3.0 does not allow; a list of `{ path, message }`, empty when it passes |
| `toNgsiLd(records \| scenario, options)` | NGSI-LD entities, each with its `@context` |
| `fromNgsiLd(entities)` | The records among the entities (a list, one entity, or JSON text); other entity types are left alone |
| `validateNgsiLd(entities)` | The structure check below |

`toNgsiLd` options: `records` (for a scenario: the library its notes name; those records are written too),
`scenarioId` (the scenario's part of the entity ids; default from its name), `coreContext` (default
`NGSI_LD_CORE_CONTEXT`, the 1.8 core context) and `complexAs` (`"JsonProperty"`, the default, or `"Property"`,
see below).

The same input always gives the same JSON, byte for byte: nothing depends on the time or on chance.

## The AAS environment

One `AssetAdministrationShell` per record, for an asset of kind `Type` (a kind of equipment, not one machine).
Its ids are made from `idBase` (default `https://openflow3d.example/equipment/`: give your own, so the ids are
yours), the record id and its version:

| Thing | id | idShort |
|---|---|---|
| Asset (`globalAssetId`) | `<idBase><record id>/<version>` | |
| Shell | `…/aas` | the record id with `.` and `-` as `_` |
| Identification submodel | `…/submodels/identification` | `Identification` |
| TechnicalData submodel | `…/submodels/technical-data` | `TechnicalData` |

**Identification**, a nameplate-like submodel (it is not the IDTA Digital Nameplate template, and does not
claim its ids): `OpenEbfVersion`, `RecordId`, `RecordVersion`, `Name`, `Manufacturer` and `Model` (when the
record has them), `EquipmentClass`, a `Basis` collection (`Source`, `Confidence`, `Date`, `Url`), `Notes`,
`Extensions` (the record's `extensions` as JSON text) and `Schema` (its `$schema`). All are `xs:string`
Properties.

**TechnicalData**:

- `Behaviour`: a collection with one element per behaviour parameter, named as in the record. A number is a
  Property of `valueType` `xs:double`, or `xs:int` for counts (places, lifts, layers); a word is `xs:string`.
  A group of parameters (`routing`, `shuttle`, `lift`, `breaks`) is a nested collection. A distribution is a
  collection with the supplemental semantic id `…/aas/Distribution`, holding `distribution` (its kind) and its
  figures (`mean`, `min`, `mode`, `max`, `sd`, `value`); an empirical one has a `values` list of points
  (`value`, `weight`).
- `Failures`: an ordered `SubmodelElementList` of collections, each with `component` (when given), `mtbf` and
  `mttr` (a number or a distribution, in seconds).
- `Validity`: one `Range` (`min`, `max`, `xs:double`) per parameter that has a validity range, nested like the
  behaviour.

Numbers are written with every digit JavaScript needs to read back the same number (`String(n)`).

**Units.** The AAS metamodel has no unit field on a Property: a Property's `semanticId` names a
`ConceptDescription`, and that carries the unit in an IEC 61360 data specification
(`https://admin-shell.io/DataSpecificationTemplates/DataSpecificationIec61360/3/0`), with a preferred name, a
data type (`REAL_MEASURE`, `INTEGER_COUNT`, `STRING`) and a definition. The units are those of OpenEBF, which
are SI and fixed:

| Parameters | Unit | NGSI-LD `unitCode` |
|---|---|---|
| `speed`, `walkSpeed` | m/s | `MTS` |
| `acceleration` | m/s² | `MSK` |
| `minGap`, `width`, `carrierPitch` | m | `MTR` |
| `cycleTime`, `pickTime`, `handlingTime`, `manoeuvreTime`, `maxDwell`, `breaks.after`, `breaks.length`, failure `mtbf` and `mttr` | s | `SEC` |
| `fatiguePerHour` | 1/h | (none) |
| counts: `places`, `orderPositions`, `sourcePositions`, `lifts`, `storageDepth`, `bufferPlacesPerLevel`, `loadsPerTrip`, `casesPerLayer`, `layers`, `maxRecirculations` | (none) | (none) |

A distribution's figures are in the unit of its parameter. The records carry no power or energy figures;
those are in an [energy model](energy.md), not in a record.

### openflow3d's semantic ids

The semantic ids are openflow3d's own, under the example namespace `https://openflow3d.example/ns/1/` (the
`.example` domain is reserved and resolves nowhere: these are stable names, not links). They are not IDTA
submodel template ids. `fromAas` finds the submodels by them.

| Semantic id (after `https://openflow3d.example/ns/1/aas/`) | Names |
|---|---|
| `Identification`, `TechnicalData` | the two submodels |
| `record/<idShort>` | an Identification element (`record/RecordId`…) |
| `Basis`, `Behaviour`, `Failures`, `Failure`, `Validity` | those collections and lists |
| `param/<class>/<path>` | a behaviour parameter, its group or its validity Range, e.g. `param/conveyor/speed`, `param/shuttle-aisle/lift.speed`; also the id of the parameter's ConceptDescription |
| `Distribution` | a supplemental semantic id: this collection is a distribution |
| `distribution/<figure>`, `distribution/values`, `distribution/point` | a distribution's figures and points |
| `failure/component`, `failure/mtbf`, `failure/mttr` | a failure's parts (mtbf and mttr have ConceptDescriptions) |

### Loading it into an AAS server

The file is a plain AAS environment in JSON, so an open-source AAS server can load it. (Described here, not
run by openflow3d's tests; check the server's own documentation for the current option names.)

- **Eclipse BaSyx** (the AAS Environment component, version 2): put the file in the folder the component is
  configured to preload environments from (its `basyx.environment` setting), or send it to the component's
  upload endpoint (`POST /upload`, as a multipart file). The shells then appear in its AAS repository and the
  submodels in its submodel repository, and a BaSyx AAS Web UI shows them with their units.
- **Eclipse FA³ST Service**: start the service with the file as its model, e.g.
  `java -jar faaast-service-starter-<version>.jar -m equipment.aas.json`, and read
  `/api/v3.0/shells` and `/api/v3.0/submodels` from its HTTP endpoint.
- To check a file against every rule of the metamodel, not only the key rules `validateAas` checks, use an
  AAS test engine, such as the open-source `aas_test_engines` Python package (`check_file` with format JSON).

To bring edited figures back, read the environment from the server (`GET /shells` and `GET /submodels`, put
together as `{ assetAdministrationShells, submodels }`) and give it to `openflow3d import-aas` or `fromAas`.

## The NGSI-LD entities

Records become entities of type `EquipmentRecord`, id `urn:ngsi-ld:EquipmentRecord:<record id>:<version>`, in
the normalized form:

- `recordId`, `recordVersion`, `openebf`, `equipmentName`, `equipmentClass`, `manufacturer`, `model`,
  `notes`: Properties.
- each behaviour parameter, named as in the record: a Property, with a `unitCode` (UN/CEFACT, the table above)
  when it is a number with a unit; a group or a distribution is a structured value.
- `failures`, `basis`, `validity`, `extensions`: structured values.

A structured value is a `JsonProperty` (`{ "type": "JsonProperty", "json": … }`, NGSI-LD 1.8 and later), kept as
plain JSON by the broker. For an older broker, `complexAs: "Property"` writes them as Properties with an object
value; a broker expands such an object's keys with the `@context`, and they come back the same when read with
the same context. `fromNgsiLd` reads both forms, and the concise form (an attribute without `type`).

A scenario gives:

- a `FlowScenario` entity (`urn:ngsi-ld:FlowScenario:<scenario id>`) with `scenarioName`, `seed`, `duration`
  and the node count;
- one entity per node, typed by its node type (`Track`, `Station`, `Sorter`, `Fleet`…), id
  `urn:ngsi-ld:<Type>:<scenario id>:<node id>`, with `nodeId`, its fields as Properties (lengths in metres
  and times in seconds get a `unitCode`; a path, a position or a distribution is a structured value), and:
  - `connectsTo`: a Relationship to each node it leads into (a track's `exits`, an `output`, a sorter's
    chutes, a fleet's drop-offs), with a `via` sub-property naming the field, and `at` when it leads into a
    place inside a node (a sorter's induct, a fleet's pick-up). Several are written as one attribute with a
    `datasetId` each;
  - `equipmentRecord`: a Relationship to the record the node was set from, with the record's `digest`;
  - `partOf`: a Relationship to the scenario.

With `records` (or, on the command line, the library), the records the scenario names follow its nodes.
Scenario entities are for other systems to read; the scenario file stays the source of a layout, and
`fromNgsiLd` reads only records.

Every entity carries the same `@context`: an object that maps each term openflow3d uses to
`https://openflow3d.example/ns/1/ngsi-ld/<term>`, then the core context. Names the core context defines
(`id`, `type`, `value`, `location`, `name`…) are never redefined. To load the entities into a broker, send
them to its batch upsert operation, `POST /ngsi-ld/v1/entityOperations/upsert` with
`Content-Type: application/ld+json`.

## The structure checks

`validateAas` checks the key rules of the AAS metamodel 3.0 in its JSON form: the fields each element needs
and their types; `modelType`; the idShort pattern (a letter, then letters, digits, `_` or `-`, not ending in
`-`, at most 128; openflow3d itself writes only letters, digits and `_`) and that siblings do not share one;
that ids are unique across shells, submodels and concept descriptions; value types (`xs:double`, `xs:int`…)
and that each value reads as its type (`"fast"` is not an `xs:double`, `2147483648` is out of range for
`xs:int`); references and their key types; list rules (items of the list's type, without idShorts, with its
value type and semantic id); asset information; and IEC 61360 concept descriptions (a preferred name in
English, a known data type). It is not a full conformance test.

`validateNgsiLd` checks entity ids (URIs, unique), types, attribute names (no spaces or `< > " ' = ; ( ) \`),
each attribute's form by its type (a Property's value is not null, a Relationship's object is a URI, a
JsonProperty has `json`…), `datasetId`s (URIs, unique within an attribute, one default instance at most),
`unitCode`, `observedAt`, sub-attributes and the `@context` shape.

`fromAas` and `fromNgsiLd` run these checks first, then check every record they read with `validateEquipment`.

## Limits

- Nothing is dropped silently: a field that a format cannot carry, or an element `fromAas` does not know, is an
  error that names it.
- An empty text is written to AAS as a Property with no value, and read back as empty text.
- `-0` is written as `0`.
- Units of the figures inside a group (`shuttle.speed`) are in the AAS concept descriptions, but not as an
  NGSI-LD `unitCode` (the group is one structured value); they are the units in the table above.
- The namespace `https://openflow3d.example/ns/1/` and the default `idBase` are examples. Give your own
  `idBase` for the ids; the semantic ids stay as they are so that `fromAas` can find the submodels.
