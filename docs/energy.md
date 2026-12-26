# Energy and CO₂

`openflow3d/energy` works out the electricity a run uses, and the CO₂ that
goes with it. A meter watches the simulation and adds up each piece of
equipment's energy from what the engine already records: whether it is busy,
driving, idle or off, its busy time, the metres a vehicle drives or a person
walks, and the loads each one moves. It only reads, so a run gives the same
results with the meter as without it, and the same scenario and seed always
give the same energy.

It reports:

- kWh in all, by kind of equipment and by each piece of equipment;
- kWh per load that left, and per order line, where the run counts them;
- a power curve: mean kW over each interval (15 minutes by default), and its peak;
- the share of the energy used while nothing was being done (idle and standby);
- with a grid carbon intensity, kg CO₂ in all and over time; with a price, the cost.

The module is experimental (v1.x): it may change in a minor release, with a
CHANGELOG note. It is not part of `openflow3d.js` or any page bundle.

## Quick start

```ts run
import { Simulation, buildScenario } from 'openflow3d';
import { recordEnergy } from 'openflow3d/energy';

// Totes on a 12 m conveyor to one station and out.
const line = (stations: number) => ({
  version: 1 as const,
  name: `${stations} station${stations > 1 ? 's' : ''}`,
  seed: 1,
  dt: 0.05,
  nodes: [
    { type: 'source' as const, id: 'in', output: 'belt', rate: 300 },
    { type: 'track' as const, id: 'belt', path: { start: [0, 0.8, 0] as [number, number, number], segments: [{ to: [12, 0.8, 0] as [number, number, number] }] }, speed: 0.8, exits: ['pack'] },
    { type: 'station' as const, id: 'pack', position: [13, 0.8, 0] as [number, number, number], processTime: 10, capacity: stations, output: 'out' },
    { type: 'sink' as const, id: 'out' },
  ],
});

const sim = new Simulation({ seed: 1, dt: 0.05 });
buildScenario(sim, line(1));
const meter = recordEnergy(sim, {
  carbon: 250, // g CO₂ per kWh
  price: 0.2, // a kWh
  model: { kinds: { station: { busy: 600, idle: 150 } } }, // your own figures
});
sim.run(3600);

const r = meter.report();
console.log(`${r.kWh.toFixed(2)} kWh, peak ${r.peak!.kW.toFixed(2)} kW, ${r.co2!.kg.toFixed(2)} kg CO₂`);
console.log(`per load: ${(r.kWhPerLoad! * 1000).toFixed(1)} Wh over ${r.loads} loads`);
for (const e of r.equipment) console.log(e.id, e.kind, e.kWh.toFixed(3));
console.log('default figures used for', r.defaults); // [ 'conveyor' ]: assumptions
```

Make the meter after the scenario is built and before it runs. `report()` can
be read at any time while the run goes on, or after it; `stop()` ends the
measured period. Give `report({ carbon, price })` to see the same run with
another carbon intensity or price without running it again.

From the command line:

```sh
openflow3d energy examples/scenarios/goods-to-person.json --carbon 250
openflow3d energy plant.json --operations ops.json --model energy.json --seed 3 --duration 28800 --csv energy.csv
openflow3d energy plant.json --json
```

It prints kWh, the peak, per load and per order line, CO₂ and cost, kWh by
kind, the ten pieces of equipment that used most, the power curve, and which
kinds used default figures. `--csv` writes a row per piece of equipment, and the
curve beside it in `<name>.curve.csv`; `--json` writes the whole run. `--every`
sets the curve's interval (seconds, default 900). The MCP server has the same as
the tool `energy_report` ([AI assistants](ai.md)).

## The default figures are assumptions

Every figure has a generic default, so a first run needs nothing. **These
defaults are rounded assumptions for a first look, not measurements, and
describe no real product.** Replace them with the figures of your own
equipment. Every report lists the kinds in the run whose figures were all
defaults (`defaults`), and the command line and the MCP tool say so too.

| Kind | Busy W | Travel W | Idle W | Standby W | J per load | J per metre | J per lift |
|---|---:|---:|---:|---:|---:|---:|---:|
| `conveyor` (W per metre of conveyor) | 40 | | 20 | 1 | 50 | | |
| `shuttle` | 1,500 | | 100 | 90 | 2,000 | | |
| `lift` (storage aisle lifts and vertical lifts) | 6,000 | | 300 | 120 | 11,000 | | |
| `vehicle` (AMRs, AGVs, forklifts) | 300 | 150 | 100 | 30 | | 400 | 6,000 |
| `person` (a hand-held terminal) | 1 | 1 | 0.3 | 0 | | | |
| `station` (W per place) | 500 | | 100 | 20 | | | |
| `workstation` | 800 | | 200 | 30 | | | |
| `sorter` | 8,000 | | 4,000 | 200 | 500 | | |
| `palletizer` (and depalletizer) | 5,000 | | 500 | 100 | 300 | | |
| `dock` (a door with its leveller) | 1,500 | | 100 | 50 | | | |
| `other` (any other equipment that reports busy time) | 1,000 | | 100 | 50 | | | |

A battery vehicle's battery is 24 kWh and charges at 85% efficiency, also
assumptions. They are in `DEFAULT_ENERGY_FIGURES`.

[Default figures and their sources](defaults.md) gives each figure the
published range found for it and its source, or says that none was found.
`ENERGY_PRESETS.low` and `.high` hold the ends of those ranges, and
`energyRange(scenario, options)` runs a scenario at the low end, the defaults
and the high end with the same seed, so the energy can be reported as a band.
Your own figures stay as they are in all three; `energyModelAt('high', model)`
gives the model it uses. The `vehicle` kind covers small robots and forklifts,
so its band is wide: give your vehicles' own figures.

### Extra kinds

The equipment of [`openflow3d/equipment-extra`](equipment-extra.md)
(experimental) has figures of its own, `EXTRA_ENERGY_FIGURES`, with low and
high ends in `EXTRA_ENERGY_PRESETS` (each with its source in
[defaults](defaults.md)). Reports count it under `other`, with `extraKind` on
each piece of equipment; your own figures go in the model's (or the energy
file's) `extraKinds`, and `kinds.other` doesn't apply to it. The busy watts
hold the whole draw while working, so the per-load figures are 0.

| Extra kind | Busy W | Idle W | Standby W |
|---|---:|---:|---:|
| `stacker` (a stacker crane; busy while it runs a cycle) | 6,000 | 500 | 50 |
| `cubegrid` (each cube-grid robot; busy while on a task) | 150 | 74 | 30 |
| `tugger` (each tugger train; busy while away from its depot) | 3,000 | 200 | 30 |

### Vehicle kinds

The `vehicle` figures stay the default for every fleet. Two narrower kinds,
`vehicle.robot` (a small robot carrying a tote or a shelf, 1.5 kWh battery)
and `vehicle.forklift` (a battery counterbalance forklift, 24 kWh), have their
own cited figures and narrower presets (`VEHICLE_ENERGY_FIGURES`,
`VEHICLE_ENERGY_PRESETS`). A fleet uses one only when you name it in the
options, by fleet id, so nothing changes for fleets you don't name:

| Kind | Busy W | Travel W | Idle W | Standby W | J per metre | J per lift |
|---|---:|---:|---:|---:|---:|---:|
| `vehicle.robot` | 150 | 100 | 74 | 30 | 0 | 0 |
| `vehicle.forklift` | 7,000 | 7,000 | 200 | 30 | 0 | 0 |

Their watts are measured whole-vehicle draws, with driving and lifting in
them, so they have no per-metre or per-lift figure. Your own figures for a
kind go in the model's `vehicleKinds`; `kinds.vehicle` doesn't apply to those
fleets, and `equipment` still wins. Reports count them under `vehicle`, with
`vehicleKind` on each vehicle. An energy file takes `fleetKinds` and
`vehicleKinds` too.

```ts run
import { energyOfScenario, energyRange } from 'openflow3d/energy';

{
  // In Node, from the repository's folder: the example distribution centre.
  const fsModule = 'node:fs';
  const { readFileSync } = await import(fsModule);
  const dc = JSON.parse(readFileSync('examples/scenarios/distribution-centre.json', 'utf8'));
  const generic = energyOfScenario(dc, { duration: 3600 });
  const forklifts = energyOfScenario(dc, { duration: 3600, fleetKinds: { forklifts: 'vehicle.forklift' } });
  console.log(generic.report.byKind.vehicle! < forklifts.report.byKind.vehicle!); // true
  console.log(forklifts.report.equipment.find((e) => e.node === 'forklifts')?.vehicleKind); // 'vehicle.forklift'
  const band = energyRange(dc, { duration: 3600, fleetKinds: { forklifts: 'vehicle.forklift' } });
  console.log(band.low.report.kWh < band.high.report.kWh); // true
}
```

## How each kind is measured

Watts apply for the time in each state; joules for each thing done.

| State | When |
|---|---|
| `busy` | Working: a station or machine processing, a shuttle or lift moving, a vehicle or person handling a load, a conveyor carrying at least one load |
| `travel` | A vehicle driving or a person walking |
| `idle` | Switched on with nothing to do: idle, waiting for a load, blocked, a vehicle waiting for traffic or standing at a drop-off that can't take its load yet, a conveyor running empty |
| `standby` | Off: outside a shift, on a break, closed, stopped or down |

- **Conveyors:** watts per metre of conveyor, busy while a load is on it, idle
  while empty (a conveyor that sleeps when empty has a low idle figure); joules
  for each load that comes onto it.
- **Storage shuttles and lifts, vertical lifts, stations, workstations,
  palletizers, docks:** busy watts for exactly their busy time, which the
  engine keeps; joules for each load moved or worked on. A station's watts are
  for each of its places (`capacity`): a station with two places, both idle,
  uses twice the idle watts of one.
- **Sorters:** busy while any carrier holds a load, idle while the loop runs
  empty; joules for each load inducted.
- **Fleet vehicles:** joules for each metre driven and each load picked up or
  set down, plus watts by state.
- **People:** watts by state and joules per metre walked (both small by default).

Times come from the engine step by step: busy time is exact; other states
change at the end of the step they change in, so a figure can be out by one
step's worth.

### Battery vehicles

A fleet in an [operations file](operations.md) with `battery` drives on its
batteries. Its vehicles' own use (driving, lifting, standing) is reported as
`fromBatteryKWh` and is **not** counted from the grid. The grid pays when a
battery is charged: each rise in a vehicle's charge, times `batteryKWh`, divided
by `chargeEfficiency`, counts as `charging` energy at that time. A battery
changed at a charger (`battery.swap`) counts the charge it gets at once. Nothing
is counted twice.

The operations file's `runtime` and `chargeTime` say how fast a battery empties
and fills; `batteryKWh` says how much energy that is. Set `batteryKWh` to the
real battery's size, so that `batteryKWh / runtime` is the vehicle's mean draw
while it drives or handles.

So a battery fleet has two measures of the energy its vehicles use: what the
battery model took out of the batteries (`batteryDrainKWh`, drops in charge ×
`batteryKWh`) and what the vehicles' own figures say (`fromBatteryKWh`). The
grid figure follows the first, because it counts what was charged. When one is
more than **twice** the other, the report has a warning (`warnings`, on stderr
from the command line, `warnings` in the MCP result) naming the fleet and both
figures. The battery model drains at one mean rate, while the figures split
driving, lifting and handling, so honest figures for one truck still differ by
some tens of percent with the mix of work; twice or half means a figure is
wrong. It waits until the fleet has used at least one full battery's worth by
either measure: before that, batteries that started part charged, or a short
stretch of unusual work, can make the two differ by chance
(`BATTERY_MISMATCH` holds both limits).

The forklift example shows it. Its battery lasts 14,400 s of work, and with
the default 24 kWh battery that is a mean draw of 6 kW, while the default
forklift figures come to under 1 kW:

```sh
openflow3d energy examples/operations/forklift-crew.json --operations examples/operations/forklift-crew-operations.json --duration 14400
# ⚠ fleet "forklifts": its battery model took 25.27 kWh out of the batteries (from battery.runtime in the
#   operations file and batteryKWh 24), but the vehicles' own figures use 4.36 kWh, 5.8 times less. …
```

Either the trucks really draw 6 kW (raise their `travel`, `busy`, `perMetre`
and `perLift`), or the battery is smaller than 24 kWh for that runtime (an
energy file with `"kinds": { "vehicle": { "batteryKWh": 4 } }` makes the two
agree, and the warning goes). Over the first hour (`--duration 3600`) less
than a battery is used, so there is no warning yet.

## Your own figures

A model sets figures by kind and by equipment, each field over the one before:
the default for the kind, then `kinds`, then the node's figures in `equipment`,
then the part's own.

```ts run
import { recordEnergy as meterFor, validateEnergyModel, type EnergyModel } from 'openflow3d/energy';
import { Simulation as Sim, buildScenario as build } from 'openflow3d';

const model: EnergyModel = {
  kinds: {
    conveyor: { busy: 25, idle: 0.5 }, // W per metre: zones that sleep when empty
    station: { busy: 450, idle: 120, standby: 0 },
  },
  equipment: {
    pack: { busy: 900 }, // this station only: busy 900 W, the rest from `kinds.station`
  },
};
console.log(validateEnergyModel(model)); // []: no problems
console.log(validateEnergyModel({ kinds: { lfit: {} } })[0]!.message); // is not a kind of equipment (did you mean "lift"?)…

const s2 = new Sim({ seed: 1, dt: 0.05 });
build(s2, line(1));
const m2 = meterFor(s2, { model });
s2.run(600);
console.log(m2.report().equipment.map((e) => `${e.id}: ${e.kWh.toFixed(3)} kWh`).join(', '));
```

Equipment ids are node ids (`pick1`, `aisle1` for all of its shuttles and
lifts) or parts spelled as failure targets (`aisle1/lift/0`,
`amr/vehicle/2`, `crew/person/0`). An id that is in no equipment of the run
is an error, with the nearest id.

The figures, all 0 or more:

| Figure | Unit | What |
|---|---|---|
| `busy`, `travel`, `idle`, `standby` | W (conveyors: W per metre) | Power in each state |
| `perLoad` | J | Each load moved or worked on; a conveyor: each load that comes onto it |
| `perMetre` | J/m | Each metre a vehicle drives or a person walks |
| `perLift` | J | Each time a vehicle picks a load up or sets one down |
| `perMetreUp` | J/m | Each metre a shuttle climbs upwards (shuttles that climb the rack, `shuttle.change: "climb"`; since 1.4), on top of its `busy` watts while climbing. Default 1,200 for shuttles, 0 for the rest |
| `batteryKWh` | kWh | Vehicles with a battery: its size (above 0) |
| `chargeEfficiency` | share | Vehicles with a battery: above 0, at most 1 |

### The energy file

On the command line (`--model`) and in the MCP tool (`energy`, `energyPath`)
the model and its grid figures are one JSON file:

```json
{
  "kinds": { "lift": { "busy": 5200, "idle": 250, "perLoad": 12000 } },
  "equipment": { "amr": { "perMetre": 300 } },
  "carbon": [420, 410, 400, 395, 390, 400, 430, 460, 450, 420, 380, 340, 320, 315, 330, 360, 400, 450, 480, 470, 455, 445, 435, 425],
  "price": 0.18,
  "currency": "EUR",
  "startHour": 6,
  "interval": 900
}
```

`energyOptionsFromFile(json)` reads it in code, and names every problem at its
path in the file (`$.kinds.lfit: is not a kind of equipment (did you mean
"lift"?)`). `--carbon` and `--price` on the command line go over the file's.

## Carbon and price

`carbon` is grid carbon intensity in grams of CO₂ per kWh; `price` is the price
of a kWh. Each is one figure, or a list of 24, one for each hour of the day
from midnight. `startHour` is the clock time at simulated time 0 (6.5 is 06:30;
default midnight), so a run from 06:00 takes the 06 figure first. Energy is
matched to the hour it is used in, also within a curve point that spans two
hours. Grid figures differ widely by country, season and hour: take them from
your grid operator or supplier. The figures in the example above are invented.

`co2.kg` and `cost.total` are the totals; `co2.gPerKWh` and `cost.perKWh` the
means over the run. Each curve point has `kgCO2` and `cost` too.

## The energy effect of a change

`replicateEnergy` runs a scenario on several seeds; `compareEnergy` pairs two
sets of runs by seed, as `pairResults` does for KPIs. With separate random
streams (the default), both runs of a pair see the same arrivals and failures,
so the difference is the change. Here, a second place at the station. It
picks the same loads, so its main effect is a second place standing idle: a
little more energy, and a higher standby share.

```ts run
import { compareEnergy, replicateEnergy } from 'openflow3d/energy';

const seeds = [1, 2, 3];
const one = replicateEnergy(line(1), { seeds, duration: 1800 });
const two = replicateEnergy(line(2), { seeds, duration: 1800 });
for (const d of compareEnergy(one, two)) {
  const sign = d.diff.mean >= 0 ? '+' : '';
  console.log(`${d.kpi}: ${d.base.mean.toFixed(3)} → ${d.variant.mean.toFixed(3)} (${sign}${d.diff.mean.toFixed(3)} ± ${d.diff.half.toFixed(3)})${d.significant ? ' *' : ''}`);
}
```

The figures compared are `Energy (kWh)`, `Peak power (kW)`, `Standby share`,
`kWh per load` and `kWh per order line` where the runs count them, and
`CO2 (kg)` and `Energy cost` with a carbon intensity or price
(`energyFigures(report)`). `energyOfScenario(scenario, { operations, seed,
duration, ...options })` is one run; it gives the scenario's KPIs with the
report, which are those of a run without the meter.

For a change made with [`applyChanges`](operations.md) (one more forklift, a
shift moved), run `replicateEnergy` on the scenario and operations it returns,
and on the originals, with the same seeds.

## What it counts

- **Loads** (`loads`, `kWhPerLoad`): loads that left at the sinks
  (`<sink>.consumed`) during the measured period. Give `counts.loads` to count
  other counters. A counter that never counted and names no equipment in the
  run (a typo, such as `oput.consumed`) gets a warning in `warnings`, with the
  nearest counter there is.
- **Order lines** (`lines`, `kWhPerLine`): lines picked at workstations and in
  pick areas (`<id>.lines`); `energyOfScenario` adds the scenario's pick
  releases. Give `counts.lines` for your own. Without any, they are `null`.
- **Standby share**: idle and standby energy over the total. A high share means
  equipment switched on with nothing to do.

The report adds up: the equipment's kWh, the kinds', the states' and the curve
points' each sum to the total, and each point's kW times its length is its kWh.

## Limits

- Energy is modelled from states, busy time, distance and counts, not from
  physics: no acceleration profiles, loads' weights or regenerative braking
  beyond what the figures carry.
- Lighting, heating, cooling, chargers' own losses beyond `chargeEfficiency`,
  and IT are not in the simulation. Add them yourself as a constant.
- Equipment the engine does not record (sources, sinks, buffers) uses nothing.
- A battery changed at a charger counts its charge when it is changed, not
  while the spare charges.
