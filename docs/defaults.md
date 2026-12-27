# Default figures and their sources

Every figure openflow3d uses when you give none (the power a lift draws, the
time to unload a pallet, how fast a person walks) is listed here with a
published range, the source of that range, and how the default compares:

- **within range**: the default lies inside the published range;
- **adjusted**: the default was changed to come into range; the old value is
  shown, and CHANGELOG.md says how much the bundled examples' results moved;
- **assumption**: no open, citable source was found, so the figure stays an
  assumption to replace with your own;
- **outside published range, proposed new value X**: the default lies outside
  every range found and has not been changed yet (only `storageShuttle.deepTime`,
  which stays 0 within 1.x so no result moves).

The defaults are generic and rounded and describe no real product. Ranges come
from peer-reviewed papers, government agencies, standards described in open
literature, university theses and open handbooks; no manufacturer data sheets.
A published range is for the situation the source studied (a type of truck, a
country, a kind of goods), so treat it as a sanity check, not as your site's
figure. Measure your own where you can.

A test (`test/defaults-sources.test.ts`) reads the tables on this page and
checks each default, low and high against the code, so they cannot drift
apart.

## Results as a band

Each area has a low and a high preset, taken from the ends of the published
ranges, so the same run can be reported as a band instead of one figure.
Figures you set yourself stay as they are; only the defaults move.

- Energy: `ENERGY_PRESETS.low` and `.high` (`openflow3d/energy`) are energy
  models; `energyModelAt('low', yourModel)` puts one under your own figures,
  and `energyRange(scenario, options)` runs all three (low, defaults, high)
  with the same seed. The KPIs are the same in all three, since energy changes
  no result.
- Site timings: `timingPreset(scenario, operations, 'fast' | 'slow')`
  (`openflow3d/operations`) returns copies with every timing default left out
  set to the fast end (short times, high speeds) or the slow end.
  `TIMING_DEFAULTS` lists them with both ends.
- Delivery stops: `DELIVERY_TIMING_PRESETS.fast` and `.slow`
  (`openflow3d/delivery`) go in `simulateDelivery`'s `timing` beside
  `DEFAULT_DELIVERY_TIMING`.

```ts run
import { Simulation } from 'openflow3d';
import { energyRange } from 'openflow3d/energy';
import { TIMING_DEFAULTS, buildOperations, timingPreset } from 'openflow3d/operations';
import { DEFAULT_DELIVERY_TIMING, DELIVERY_TIMING_PRESETS } from 'openflow3d/delivery';

// One inbound door onto a conveyor; its unload and docking times left to the defaults.
const site = {
  version: 1 as const,
  name: 'one door',
  seed: 3,
  dt: 0.25,
  duration: 7200,
  nodes: [
    { type: 'dock' as const, id: 'door', position: [0, 0, 0] as [number, number, number], mode: 'inbound' as const, interval: 1800, capacity: 20, output: 'belt' },
    { type: 'track' as const, id: 'belt', path: { start: [1.5, 0.4, 0] as [number, number, number], segments: [{ straight: 6 }] }, speed: 1.5, exits: ['out'] },
    { type: 'sink' as const, id: 'out' },
  ],
  kpis: [{ name: 'Time at the door (s)', mean: 'door.dwell' }],
};

// Energy as a band: low end, defaults, high end; the same seed, the same KPIs.
const e = energyRange(site, { carbon: 250 });
console.log(`energy ${e.low.report.kWh.toFixed(2)} to ${e.high.report.kWh.toFixed(2)} kWh (defaults ${e.default.report.kWh.toFixed(2)})`);

// Timings as a band: the door's defaults at their fast and slow ends.
const dwell = (sc: typeof site) => {
  const sim = new Simulation({ seed: sc.seed, dt: sc.dt });
  const built = buildOperations(sim, sc, { operations: 1 });
  sim.run(sc.duration);
  return built.kpis[0]!.value(sim);
};
const fast = timingPreset(site, undefined, 'fast').scenario;
const slow = timingPreset(site, undefined, 'slow').scenario;
console.log(`time at the door ${dwell(fast).toFixed(0)} to ${dwell(slow).toFixed(0)} s (defaults ${dwell(site).toFixed(0)})`);
console.log(TIMING_DEFAULTS.find((d) => d.key === 'dock.handlingTime')); // { key, place, field, value: 60, low: 55, high: 70, unit: 's' }

// Delivery stops: pass either preset as `timing` to simulateDelivery.
console.log(DEFAULT_DELIVERY_TIMING.park, DELIVERY_TIMING_PRESETS.fast.park, DELIVERY_TIMING_PRESETS.slow.park);
```

## Energy (`openflow3d/energy`)

`DEFAULT_ENERGY_FIGURES`, by kind. A figure of 0 in the code means the kind
has no such use (a conveyor doesn't drive) and is not listed. The low and high
columns are `ENERGY_PRESETS.low` and `.high`; the `low` preset is the end that
uses less energy, so for `chargeEfficiency` it holds the higher figure.

Published energy figures for warehouse equipment are scarce: most come from
makers' data sheets, which this page doesn't use. So most rows below are
assumptions, and their presets are about half and double the default.

| Key | Default | Published range | Low | High | Unit | Status | Source |
|---|---:|---|---:|---:|---|---|---|
| `energy.conveyor.busy` | 40 | — | 20 | 80 | W per m | assumption | No open absolute figure found. [HL12] measured roller conveyors but keeps the figures private ("the one-digit watt range" per roller) |
| `energy.conveyor.idle` | 20 | 20–37 | 20 | 37 | W per m | adjusted (was 4) | [HL16]: idle draw of a belt and a flat-belt roller conveyor running empty is 51% to 92% of the draw at nominal load, so 20 to 37 W/m beside a busy 40 W/m. The old 4 W/m fitted only zoned conveyors that stop when empty, for which no open source was found; set a lower `idle` for those |
| `energy.conveyor.standby` | 1 | — | 0.5 | 2 | W per m | assumption | No open source found. [HL12]: 27% of a drum-motor conveyor's input goes to its power supply and controls |
| `energy.conveyor.perLoad` | 50 | — | 25 | 100 | J per load | assumption | No open source found |
| `energy.shuttle.busy` | 1500 | — | 750 | 3000 | W | assumption | No open source found. [EK23] give a 40 kg shuttle carrying a 20 kg tote at 2 to 4 m/s; at 2 m/s² that needs well under 1 kW |
| `energy.shuttle.idle` | 100 | — | 50 | 200 | W | assumption | No open source found |
| `energy.shuttle.standby` | 90 | 91 | 45 | 180 | W | adjusted (was 40) | [SSH18] Table 7: 911.29 W standby for a ten-level shuttle system, 91 W a shuttle as the paper divides it. One system only, and the same figure appears in another table, so treat it with care. With one figure and no range, the presets are about half and double the default |
| `energy.shuttle.perLoad` | 2000 | — | 1000 | 4000 | J per load | assumption | [SSH18] measured shuttle and lift together: 6.7 to 7.9 Wh a double cycle (two loads), 12 to 14 kJ a load; not split between shuttle and lift |
| `energy.shuttle.perMetreUp` | 1200 | — | 600 | 2400 | J per m | assumption | Climbing shuttles (`shuttle.change: "climb"`). No open source found: a 40 kg shuttle gains 40 × 9.81 = 392 J of potential energy a metre, and at about a third efficiency overall (motor, gear, controls) that is about 1,200 J. The presets are half and double |
| `energy.lift.busy` | 6000 | — | 3000 | 12000 | W | assumption | No open source found |
| `energy.lift.idle` | 300 | — | 150 | 600 | W | assumption | No open source found |
| `energy.lift.standby` | 120 | — | 60 | 240 | W | assumption | No open source found |
| `energy.lift.perLoad` | 11000 | 10000–12000 | 10000 | 12000 | J per load | adjusted (was 15000) | [SSH18]: 12 to 14 kJ a load for shuttle and lift together, so 10 to 12 kJ for the lift beside the shuttle's 2 kJ; 11 kJ brings the pair to 13 kJ (the old 15 kJ gave 17 kJ) |
| `energy.vehicle.busy` | 300 | 150–10000 | 150 | 10000 | W | within range | Small robot handling a load about 150 W ([SF24] Table A1: controls 63 W, drives 36 W, lifting 52 W); counterbalance forklifts 4 to 10 kWh an hour in the VDI 2198 cycle ([LSWH24], a survey of 30 type sheets), 6.5 to 7.3 kW measured on 8 t trucks ([BY25]) |
| `energy.vehicle.travel` | 150 | 100–10000 | 100 | 10000 | W | within range | [SF24]: a small robot's mean draw while driving is at most 100.2 W; forklifts as above ([LSWH24], [BY25]) |
| `energy.vehicle.idle` | 100 | 74– | 74 | 200 | W | within range | [SF24] Table A1: a small robot switched on and standing, about 74 W (controls 63 W, drives 11 W). No open figure for larger vehicles |
| `energy.vehicle.standby` | 30 | — | 15 | 60 | W | assumption | No open source for a vehicle switched off or parked outside a shift. ([SF24]'s "standby" is switched on, which is `idle` here) |
| `energy.vehicle.perMetre` | 400 | — | 200 | 800 | J per m | assumption | No open source found |
| `energy.vehicle.perLift` | 6000 | — | 3000 | 12000 | J per lift | assumption | No open source found |
| `energy.vehicle.batteryKWh` | 24 | 0.3–110 | 24 | 24 | kWh | within range | Small robots 0.29 and 1.5 kWh ([SF24]); forklifts 20 kWh ([LSWH24]), 32 kWh ([W25]), 110 kWh for 8 t trucks ([BY25]). Set your own vehicle's: the presets keep 24 |
| `energy.vehicle.chargeEfficiency` | 0.85 | 0.63–0.97 | 0.7 | 0.95 | share | within range | [L15]: cycle efficiency of lead-acid 63% to 90% (most quoted 70% to 80%), lithium-ion 75% to 97% |
| `energy.vehicle.robot.busy` | 150 | 150 | 75 | 300 | W | within range | [SF24] Table A1: a small robot handling a load draws about 150 W (controls 63 W, drives 36 W, lifting 52 W). One robot measured, so the presets are about half and double |
| `energy.vehicle.robot.travel` | 100 | up to 100 | 50 | 200 | W | within range | [SF24]: a small robot's mean draw while driving is at most 100.2 W. As measured it includes the drives, so the kind's `perMetre` is 0 |
| `energy.vehicle.robot.idle` | 74 | 74 | 37 | 148 | W | within range | [SF24] Table A1: switched on and standing, about 74 W (controls 63 W, drives 11 W) |
| `energy.vehicle.robot.standby` | 30 | — | 15 | 60 | W | assumption | As `energy.vehicle.standby`: no open source for a vehicle switched off |
| `energy.vehicle.robot.batteryKWh` | 1.5 | 0.3–1.5 | 1.5 | 1.5 | kWh | within range | [SF24]: the two robots studied have 0.29 and 1.5 kWh batteries. Set your own: the presets keep 1.5 |
| `energy.vehicle.robot.chargeEfficiency` | 0.85 | 0.63–0.97 | 0.7 | 0.95 | share | within range | As `energy.vehicle.chargeEfficiency` ([L15]) |
| `energy.vehicle.forklift.busy` | 7000 | 4000–10000 | 4000 | 10000 | W | within range | Battery counterbalance forklifts use 4 to 10 kWh an hour in the VDI 2198 working cycle ([LSWH24], a survey of 30 type sheets); 6.5 to 7.3 kW measured on 8 t trucks ([BY25]). The cycle mixes driving and lifting, so `busy` and `travel` both take it and the kind's `perLift` and `perMetre` are 0 (a per-lift figure on top would count lifting twice) |
| `energy.vehicle.forklift.travel` | 7000 | 4000–10000 | 4000 | 10000 | W | within range | As `energy.vehicle.forklift.busy` ([LSWH24], [BY25]) |
| `energy.vehicle.forklift.idle` | 200 | — | 100 | 400 | W | assumption | No open figure for a forklift switched on and standing; twice the `vehicle` idle, for a larger controller and lights |
| `energy.vehicle.forklift.standby` | 30 | — | 15 | 60 | W | assumption | As `energy.vehicle.standby` |
| `energy.vehicle.forklift.batteryKWh` | 24 | 20–110 | 24 | 24 | kWh | within range | 20 kWh ([LSWH24]) and 32 kWh ([W25]) for forklifts, 110 kWh for 8 t trucks ([BY25]). Set your own: the presets keep 24 |
| `energy.vehicle.forklift.chargeEfficiency` | 0.85 | 0.63–0.97 | 0.7 | 0.95 | share | within range | As `energy.vehicle.chargeEfficiency` ([L15]) |
| `energy.person.busy` | 1 | 0.07–1.5 | 0.3 | 1.5 | W | adjusted (was 5) | [CH10] measured a smartphone: 0.07 W suspended, 0.27 W idle, about 1.05 W in a call without the screen, 1.3 W with a bright screen. No open measurement of hand-held terminals with scanners found |
| `energy.person.travel` | 1 | 0.07–1.5 | 0.3 | 1.5 | W | adjusted (was 5) | As `energy.person.busy` ([CH10]) |
| `energy.person.idle` | 0.3 | 0.07–1.5 | 0.07 | 1.5 | W | adjusted (was 5) | As `energy.person.busy` ([CH10]): 0.27 W idle with the screen off |
| `energy.station.busy` | 500 | — | 250 | 1000 | W per place | assumption | No open source found for a generic station |
| `energy.station.idle` | 100 | — | 50 | 200 | W per place | assumption | No open source found |
| `energy.station.standby` | 20 | — | 10 | 40 | W per place | assumption | No open source found |
| `energy.workstation.busy` | 800 | — | 400 | 1600 | W | assumption | Only part found: a desktop computer 50 to 70 W working and screens 20 to 60 W each ([D21]); lights, pick-to-light and the port's own drives have no open source |
| `energy.workstation.idle` | 200 | — | 100 | 400 | W | assumption | [D21]: a desktop computer idles at about 20 W; the rest as above |
| `energy.workstation.standby` | 30 | — | 15 | 60 | W | assumption | No open source found |
| `energy.sorter.busy` | 8000 | — | 4000 | 16000 | W | assumption | No open source found (makers' figures only) |
| `energy.sorter.idle` | 4000 | — | 2000 | 8000 | W | assumption | No open source found |
| `energy.sorter.standby` | 200 | — | 100 | 400 | W | assumption | No open source found |
| `energy.sorter.perLoad` | 500 | — | 250 | 1000 | J per load | assumption | No open source found |
| `energy.palletizer.busy` | 5000 | — | 2500 | 10000 | W | assumption | No open source found that could be checked |
| `energy.palletizer.idle` | 500 | — | 250 | 1000 | W | assumption | No open source found |
| `energy.palletizer.standby` | 100 | — | 50 | 200 | W | assumption | No open source found |
| `energy.palletizer.perLoad` | 300 | — | 150 | 600 | J per load | assumption | No open source found |
| `energy.dock.busy` | 1500 | — | 750 | 3000 | W | assumption | No open source found (makers' figures only) |
| `energy.dock.idle` | 100 | — | 50 | 200 | W | assumption | No open source found |
| `energy.dock.standby` | 50 | — | 25 | 100 | W | assumption | No open source found |
| `energy.stacker.busy` | 6000 | 2200– | 2200 | 12000 | W | assumption | A stacker crane (`openflow3d/equipment-extra`) while it runs a cycle, travel and lift together, so its `perLoad` is 0. The only open measurement found is of a mini-load crane: 19.14 Wh in a 30.84 s double cycle, about 2.2 kW on average ([SSH18] Table 3), the low preset. A pallet crane moves far more mass; no open measurement of one found ([RRF20] give their simulated energies in charts only), so the default and the high preset are assumptions |
| `energy.stacker.idle` | 500 | 317– | 317 | 1000 | W | assumption | Switched on and standing: the measured mini-load crane's standby load is 316.85 W ([SSH18] Table 3), the low preset; a pallet crane's larger drives and controls are assumed to need more |
| `energy.stacker.standby` | 50 | — | 25 | 100 | W | assumption | Switched off or down: no open source found |
| `energy.cubegrid.busy` | 150 | 150 | 75 | 300 | W per robot | assumption | A cube-grid robot (`openflow3d/equipment-extra`) while on a task, driving and lifting bins. No open measurement of such a robot found; taken from the nearest measured class, a small battery robot handling a load at about 150 W ([SF24] Table A1, as `energy.vehicle.robot.busy`), with the presets about half and double |
| `energy.cubegrid.idle` | 74 | 74 | 37 | 148 | W per robot | assumption | As above: a small robot switched on and standing, about 74 W ([SF24] Table A1) |
| `energy.cubegrid.standby` | 30 | — | 15 | 60 | W per robot | assumption | As `energy.vehicle.standby`: no open source |
| `energy.tugger.busy` | 3000 | — | 1500 | 7000 | W per train | assumption | A tugger train (`openflow3d/equipment-extra`) while away from its depot, driving and standing at stops. No open measurement of a tow tractor found. Battery counterbalance forklifts use 4 to 10 kWh an hour in the VDI 2198 cycle, which lifts as well as drives ([LSWH24]); a tug that only drives, at walking pace, with stops, is assumed to use less, so the high preset is the forklift default (7 kW) |
| `energy.tugger.idle` | 200 | — | 100 | 400 | W per train | assumption | As `energy.vehicle.forklift.idle`: no open figure for a vehicle switched on and standing |
| `energy.tugger.standby` | 30 | — | 15 | 60 | W per train | assumption | As `energy.vehicle.standby` |
| `energy.other.busy` | 1000 | — | 500 | 2000 | W | assumption | A placeholder for any other equipment; give your own |
| `energy.other.idle` | 100 | — | 50 | 200 | W | assumption | As above |
| `energy.other.standby` | 50 | — | 25 | 100 | W | assumption | As above |

Notes:

- `vehicle` is one kind for small robots, guided vehicles and forklifts, whose
  published draws differ some fifty times; its band is wide for that reason.
  Give your own vehicle's figures, or at least those of its class.
- **Vehicle kinds** (`vehicle.robot`, `vehicle.forklift`) are two of those
  classes, with narrower presets (`VEHICLE_ENERGY_FIGURES`,
  `VEHICLE_ENERGY_PRESETS`). A fleet uses one only when the energy options
  name it, by fleet id: `fleetKinds: { forklifts: 'vehicle.forklift' }` (also
  in an energy file). Other fleets keep the `vehicle` figures, so results
  change only for the fleets you name. Their own figures go in the model's
  `vehicleKinds`; reports still count them under `vehicle`, with
  `vehicleKind` on each vehicle. Their watts are whole-vehicle measurements,
  so their per-metre and per-lift figures are 0.
- **Extra kinds** (`stacker`, `cubegrid`, `tugger`) are the equipment of
  `openflow3d/equipment-extra` (`EXTRA_ENERGY_FIGURES`, `EXTRA_ENERGY_PRESETS`);
  reports count them under `other`, with `extraKind` on each. No open
  measurement of a pallet stacker crane, a cube-grid robot or a tow tractor
  was found, so their rows are assumptions, each anchored where it could be
  on the nearest measured class.
- **Regenerative recovery** is not modelled: every figure is energy drawn,
  none is given back. Published recovery is about 34% to 35% of the energy of
  a storage and retrieval machine for long, heavy loads, in simulation
  ([Z26]), and up to 56% of the energy of lowering a forklift's load (quoted
  second-hand by [BY25]). Lower your own figures by that share if your
  equipment recovers energy.
- For scale, a measured mini-load crane uses about 19 Wh a double cycle and
  317 W standing by ([SSH18]); pallet shuttle systems need 81 to 245 Wh a
  cycle in [DBTL19].

[HL12] Hafner, N., Lottersberger, F. (2012). Energy efficiency in material flow systems (effMFS). *FME Transactions* 40(4), 181–186. https://simlab.mas.bg.ac.rs/_media/istrazivanje/fme/vol40/4/5_hlottersb.pdf<br>
[HL16] Hafner, N., Lottersberger, F. (2016). Intralogistics systems: optimization of energy efficiency. *FME Transactions* 44, 256–262. https://doi.org/10.5937/fmet1603256H<br>
[RRF20] Rücker, A., Rief, J., Fottner, J. (2020). Development of a method for the energy efficiency determination of stacker cranes in automated high-bay warehouses. *FME Transactions* 48(4), 753–760. https://www.mas.bg.ac.rs/_media/istrazivanje/fme/vol48/4/4_a_ruecker_et_al.pdf<br>
[SSH18] Stöhr, T., Schadler, M., Hafner, N. (2018). Benchmarking the energy efficiency of diverse automated storage and retrieval systems. *FME Transactions* 46, 330–335. https://doi.org/10.5937/fmet1803330S<br>
[EK23] Ekren, B. Y., Kaya, B., Küçükyaşar, M. (2023). Shuttle-based storage and retrieval systems designs from multi-objective perspectives: total investment cost, throughput rate and sustainability. *Sustainability* 15(1), 762. https://doi.org/10.3390/su15010762<br>
[SF24] Sperling, M., Furmans, K. (2024). Energy requirement modeling for automated guided vehicles considering material flow and layout data. *Designs* 8(3), 48. https://doi.org/10.3390/designs8030048<br>
[LSWH24] Link, S., Stephan, A., Weymann, L., Hettesheimer, T. (2024). Techno-economic suitability of batteries for different mobile applications: a cell selection methodology based on cost parity pricing. *World Electric Vehicle Journal* 15, 401. https://doi.org/10.3390/wevj15090401<br>
[BY25] Bağmancı, M., Yuca, N. (2025). From lead-acid to lithium-ion: battery replacement and performance optimization in industrial forklifts. *International Journal of Energy Studies* 10(3), 1091–1105. https://doi.org/10.58559/ijes.1717942<br>
[W25] Wu et al. (2025). Energy consumption analysis and thermal equilibrium research of high-voltage lithium battery electric forklifts. *Applied Sciences* 15, 9854. https://doi.org/10.3390/app15189854<br>
[L15] Luo, X., Wang, J., Dooner, M., Clarke, J. (2015). Overview of current development in electrical energy storage technologies and the application potential in power system operation. *Applied Energy* 137, 511–536. https://doi.org/10.1016/j.apenergy.2014.09.081<br>
[CH10] Carroll, A., Heiser, G. (2010). An analysis of power consumption in a smartphone. *USENIX Annual Technical Conference*, 271–284. https://www.usenix.org/legacy/event/usenix10/tech/full_papers/Carroll.pdf<br>
[D21] Dahowski, R. (2021). *Managing Army plug load equipment energy use: workstation computer systems*. Pacific Northwest National Laboratory, PNNL-SA-160987 (US Department of Energy).<br>
[Z26] Žagar, D., Motaln, M., Belšak, A., Jerman, B., Ting, L., Lerher, T. (2026). A simulation model of automated storage and retrieval systems for long and heavy loads. *Applied Sciences* 16(1), 248. https://doi.org/10.3390/app16010248<br>
[DBTL19] D'Antonio, G., Bruno, G., Traini, E., Lombardi, F. (2019). An analytical model to estimate AVS/RS energy consumption. *IFAC-PapersOnLine* 52, 24–29. https://doi.org/10.1016/j.ifacol.2019.11.086

## Site timings (`openflow3d` and `openflow3d/operations`)

`TIMING_DEFAULTS`: what a dock, a fleet, a crew, a workstation, a pick area,
drivers and a staging area use when the scenario or operations file leaves a
time or speed out. The low and high columns are the ends `timingPreset` uses:
`fast` takes the low times and the high speeds, `slow` the opposite.

| Key | Default | Published range | Low | High | Unit | Status | Source |
|---|---:|---|---:|---:|---|---|---|
| `dock.maneuverTime` | 60 | — | 30 | 120 | s each way | assumption | No open time study of backing a truck onto a door or pulling away found. For scale, placing a dock plate takes 0.887 worker-minutes ([BS82]) |
| `dock.handlingTime` | 60 | 55–70 | 55 | 70 | s per pallet | adjusted (was 30) | About 30 minutes to unload a truck ([KK24], simulated; [R20]), over 26 to 33 pallets, is 55 to 70 s a pallet. [BS82]: 1.153 worker-hours for a 20-pallet trailer |
| `fleet.speed` | 1.5 | 1.3–4.2 | 1.3 | 2.8 | m/s | within range | Robots: 1.3 to 1.5 m/s ([LT19]), 2 m/s ([BSU22]); forklifts in a warehouse 8 to 15 km/h, 2.2 to 4.2 m/s ([DB24], a weak source). The fast preset stops at 2.8 m/s (10 km/h) |
| `fleet.handlingTime` | 4 | 1–15 | 2 | 15 | s | within range | Robots lifting or setting down a load 2 to 5 s ([BSU22]), 3 s ([M18]); forklifts 0.17 to 0.24 min a move (10 to 15 s, [BS82]) |
| `crew.speed` | 1.2 | 0.8–1.46 | 0.8 | 1.46 | m/s | within range | Comfortable walking 1.27 to 1.46 m/s by age and sex ([B97]); 0.94 to 1.43 m/s in a meta-analysis ([BA11]); a picker 0.8 m/s in [LOG24]; pushing a cart 0.25 to 1.1 m/s ([EM17]) |
| `workstation.pickTime` | 4 | 3.6–18 | 3.6 | 8 | s per item | within range | Up to 1000 lines an hour (3.6 s) at goods-to-person stations, 600 an hour (6 s) with robots bringing shelves ([BKW19]); 6 s a line, 200 to 300 lines an hour ([LT19]); 8 s a unit ([M18]) |
| `pickArea.pickTime` | 12 | 10–20 | 10 | 20 | s per line | within range | Search and pick 10 s an item ([H09]), 20 s ([SSW16]) |
| `pickArea.setupTime` | 180 | 180 | 90 | 360 | s per tour | adjusted (was 20) | 3 minutes a tour in both [H09] and [SSW16]; setup is about 10% of a picker's time ([DLR07]). With one figure and no range, the presets are half and double the default |
| `pickArea.dropTime` | 20 | — | 10 | 40 | s per tour | assumption | No open source found for handing over a finished tour |
| `drivers.boardTime` | 10 | — | 5 | 20 | s | assumption | No open source found for getting on a vehicle and ready to drive |
| `staging.loadTime` | 10 | 8.5–17 | 8.5 | 17 | s per load | within range | A load in staging is an order (a case or tote) unless `pallets` is set: hand-stacked loading 423 cases a worker-hour, 8.5 s ([BS82]); 54 roll cages in 15 minutes, 17 s ([R20]). With `pallets`, set your own: loading a pallet is 1 to 3 minutes ([BS82]: 106 s; [DB24]: 2 to 3 min) |
| `battery.low` | 0.2 | 0.2 | — | — | share | within range | Only 80% of a lead-acid battery's charge can be used without damage ([GEW08]); 20% as the threshold in [BRM25] |
| `battery.resume` | 0.8 | 0.5–1 | — | — | share | within range | Recharged to 50%, 80% or 100% ([BRM25]) |
| `dock.capacity` | 26 | 26–33 | — | — | pallets | within range | 33 euro pallets (1.2 × 0.8 m) on a standard semi-trailer ([DFT10]); 26 of 1.2 × 1.0 m from the same trailer's 13 rows of two (worked out from [DFT10], not quoted) |
| `conveyor.speed` | 0.8 | — | — | — | m/s | assumption | No open, citable source found for carton or tote conveyors (makers' figures only) |
| `sorter.speed` | 2 | — | — | — | m/s | assumption | No open source found (makers' figures only) |
| `storageShuttle.speed` | 2 | 2–4 | — | — | m/s | within range | Shuttle speed 2 to 4 m/s ([L16] Table 2; [EK23]) |
| `storageShuttle.accel` | 2 | 1–3 | — | — | m/s² | within range | 1 to 3 m/s² ([L16] Table 2) |
| `storageShuttle.handlingTime` | 3 | 3–3.4 | — | — | s | adjusted (was 2) | Load transfer 3.4 s ([L16]), 3 s ([EK23]) |
| `storageShuttle.changeTime` | 5 | — | — | — | s | assumption | Getting on or off the aisle's lift, or latching onto a level after climbing, for shuttles that serve several levels (`shuttle.changeTime`). No open source found; set your own |
| `storageShuttle.climbSpeed` | 1 | — | — | — | m/s | assumption | Climbing speed of shuttles that climb the rack (`shuttle.climbSpeed`, `change: "climb"`). No open source found; makers quote about 1 to 1.5 m/s for climbing robots, and 1 is the low end of that |
| `storageShuttle.climbAccel` | 1 | — | — | — | m/s² | assumption | Climbing acceleration (`shuttle.climbAccel`). No open source found; set your own |
| `storageShuttle.deepTime` | 0 | 3.2 | — | — | s per position | outside published range, proposed new value 3.2 | Extra transfer time per position deeper in racks more than one load deep (`shuttle.deepTime`). [EK16] use a 4 s transfer single-deep and 16.8 s five-deep, about 3.2 s per position. 0 keeps the timing double-deep racks have always had; a new default waits for 2.0 |
| `storageLift.speed` | 3 | 1.5–3 | — | — | m/s | within range | 1.5 to 3 m/s ([L16] Table 2); 2 m/s ([EK23]) |
| `storageLift.accel` | 2 | 1.5–2.25 | — | — | m/s² | adjusted (was 3) | 1.5 to 2.25 m/s² ([L16] Table 2) |
| `storageLift.handlingTime` | 1.5 | 1.5–3 | — | — | s | within range | 1.5 s ([L16]), 3 s ([EK23]) |
| `verticalLift.speed` | 2 | 1.5–3 | — | — | m/s | within range | As `storageLift.speed` |
| `verticalLift.accel` | 2 | 1.5–2.25 | — | — | m/s² | within range | As `storageLift.accel` |

The rows without low and high are not in the presets: battery thresholds are
rules of the site, and conveyor, sorter, shuttle and lift figures belong to
the equipment's design rather than to how fast work goes. They are listed so
that every default has a source or is marked an assumption.

Battery times have no defaults (`runtime` and `chargeTime` are required). For
reference: a lead-acid battery lasts one 8-hour shift, 5 to 6 hours of
constant use, charges in 8 hours and then cools for 8 ([GEW08]); a battery
change takes 5 to 15 minutes with equipment and 45 or more by hand ([GEW08]),
15 to 20 minutes a shift ([DOE16]).

[BS82] Bouma, J. C., Shaffer, P. F. (1982). *Evaluation of slipsheets for unitized shipment of groceries in trailers*. US Department of Agriculture, Agricultural Marketing Service, Marketing Research Report 1121 (its pallet figures are the baseline it compares with). https://ageconsearch.umn.edu/record/313808/files/mrr1121.pdf<br>
[KK24] Kravchuk, P., Kravchuk, N. (2024). Optimization of logistic solutions for incoming and outgoing trucks system using a simulated cross-docking centre environment. *Mathematical Modelling of Engineering Problems* 11(7), 1913–1921. https://doi.org/10.18280/mmep.110722<br>
[R20] Rijal, A. (2020). *Managing external temporal constraints in manual warehouses*. PhD thesis, Erasmus University Rotterdam, ERIM PhD Series EPS-2020-506-LIS. https://repub.eur.nl/pub/129374<br>
[LT19] Lamballais Tessensohn, T. (2019). *Optimizing the performance of robotic mobile fulfillment systems*. PhD thesis, Erasmus University Rotterdam, ERIM PhD Series EPS-2019-411-LIS. https://repub.eur.nl/pub/116477<br>
[BSU22] Boysen, N., Schwerdfeger, S., Ulmer, M. (2022). Robotized sorting systems: large-scale scheduling under real-time conditions with limited lookahead. Working Paper 5/2022, Faculty of Economics and Management (FEMM), Otto von Guericke University Magdeburg. https://journals.ub.ovgu.de/index.php/FEMM-WPS/article/view/2066<br>
[DB24] Doçi, I., Baxhuku, V. (2024). Forklift operations in the warehouse: design and analysis with graphical modelling and simulations. *U.P.B. Scientific Bulletin, Series D* 86(1). https://scientificbulletin.upb.ro/static/pdfs/rez130_958584.pdf<br>
[M18] Merschformann, M., Lamballais, T., de Koster, M. B. M., Suhl, L. (2018). Decision rules for robotic mobile fulfillment systems. arXiv:1801.06703. https://arxiv.org/abs/1801.06703<br>
[B97] Bohannon, R. W. (1997). Comfortable and maximum walking speed of adults aged 20–79 years: reference values and determinants. *Age and Ageing* 26, 15–19. https://doi.org/10.1093/ageing/26.1.15<br>
[BA11] Bohannon, R. W., Andrews, A. W. (2011). Normal walking speed: a descriptive meta-analysis. *Physiotherapy* 97, 182–189. https://doi.org/10.1016/j.physio.2010.12.004<br>
[LOG24] Lorenz, C., Otto, A., Gendreau, M. (2024). On picking operations in e-commerce warehouses: insights from the complete-information counterpart. arXiv:2410.14316. https://arxiv.org/abs/2410.14316<br>
[EM17] Elbert, R., Müller, J. P. (2017). The impact of item weight on travel times in picker-to-parts order picking: an agent-based simulation approach. *Proceedings of the 2017 Winter Simulation Conference*. https://www.informs-sim.org/wsc17papers/includes/files/263.pdf<br>
[BKW19] Boysen, N., de Koster, R., Weidinger, F. (2019). Warehousing in the e-commerce era: a survey. *European Journal of Operational Research* 277(2), 396–411. https://doi.org/10.1016/j.ejor.2018.08.023<br>
[H09] Henn, S. (2009). Algorithms for on-line order batching in an order-picking warehouse. Working Paper 34/2009, FEMM, Otto von Guericke University Magdeburg. https://journals.ub.ovgu.de/index.php/FEMM-WPS/article/view/204<br>
[SSW16] Scholz, A., Schubert, D., Wäscher, G. (2016). Order picking with multiple pickers and due dates: simultaneous solution of order batching, batch assignment and sequencing, and picker routing problems. Working Paper 5/2016, FEMM, Otto von Guericke University Magdeburg. https://www.fww.ovgu.de/fww_media/femm/femm_2016/2016_05.pdf<br>
[DLR07] de Koster, R., Le-Duc, T., Roodbergen, K. J. (2007). Design and control of warehouse order picking: a literature review. *European Journal of Operational Research* 182, 481–501. https://doi.org/10.1016/j.ejor.2006.07.009<br>
[GEW08] Gaines, L., Elgowainy, A., Wang, M. (2008). *Full fuel-cycle comparison of forklift propulsion systems*. Argonne National Laboratory, ANL/ESD/08-3. https://www.energy.gov/sites/prod/files/2014/03/f11/forklift_anl_esd.pdf<br>
[DOE16] US Department of Energy, Fuel Cell Technologies Office (2016). *Early markets: fuel cells for material handling equipment* (fact sheet). https://www.energy.gov/sites/prod/files/2016/12/f34/fcto_early_markets_mhe_fact_sheet.pdf<br>
[BRM25] Bischoff, J., Rinciog, A., Meyer, A. (2025). Reinforcement learning for AMR charging decisions: the impact of reward and action space design. arXiv:2505.11136. https://arxiv.org/abs/2505.11136<br>
[DFT10] UK Department for Transport (2010). *Longer semi-trailer feasibility study and impact assessment: final summary report*. https://www.gov.uk/government/uploads/system/uploads/attachment_data/file/3820/report.pdf<br>
[L16] Lerher, T. (2016). Multi-tier shuttle-based storage and retrieval systems. *FME Transactions* 44, 285–290. https://doi.org/10.5937/fmet1603285L<br>
[EK16] Eder, M., Kartnig, G. (2016). *FME Transactions* 44, 174ff (title not checked; DOI only). https://doi.org/10.5937/fmet1602174E

## The delayed-truck example site

`examples/operations/forklift-dock.json` and its operations file (used by
`delayImpact` in docs/operations.md and by `examples/browser/delay.html`) is an
invented site. Its own figures, read from the files by the test:

| Key | Default | Published range | Low | High | Unit | Status | Source |
|---|---:|---|---:|---:|---|---|---|
| `example.dock.handlingTime` | 60 | 55–70 | — | — | s per pallet | adjusted (was 30) | As `dock.handlingTime` ([KK24], [R20]) |
| `example.dock.capacity` | 26 | 26–33 | — | — | pallets | within range | As `dock.capacity` ([DFT10]) |
| `example.truck.loadsMin` | 18 | 0–33 | — | — | pallets | within range | Fewer than a full trailer ([DFT10]) |
| `example.truck.loadsMax` | 24 | 0–33 | — | — | pallets | within range | As above |
| `example.truck.window` | 2700 | 1800–5400 | — | — | s from booking to leave-by | adjusted (was 1800) | About 30 minutes to unload ([KK24], [R20]); an hour to an hour and a half at the door in all ([KK24]). 45 minutes sits inside that range and, at 60 s a pallet, leaves room for 18 to 24 pallets, so only a delayed truck runs late |
| `example.truck.early` | 300 | — | — | — | s at most early | assumption | Invented |
| `example.truck.late` | 900 | — | — | — | s at most late | assumption | Invented |
| `example.truck.noShow` | 0.05 | — | — | — | share | assumption | Invented |
| `example.conveyor.speed` | 0.3 | — | — | — | m/s | assumption | Slow, as pallet conveyors are; no open, citable source found (see `conveyor.speed`) |
| `example.crew.speed` | 1.3 | 0.8–1.46 | — | — | m/s | within range | As `crew.speed` ([B97], [BA11]) |
| `example.crew.breakAfter` | 7200 | — | — | — | s | assumption | Invented |
| `example.crew.breakLength` | 900 | — | — | — | s | assumption | Invented |
| `example.fleet.speed` | 2.2 | 2.2–4.2 | — | — | m/s | adjusted (was 2) | Forklifts in a warehouse 8 to 15 km/h ([DB24], a weak source) |
| `example.fleet.handlingTime` | 15 | 10–15 | — | — | s | within range | Forklift moves of 0.17 to 0.24 min ([BS82]) |
| `example.drivers.boardTime` | 15 | — | — | — | s | assumption | As `drivers.boardTime` |
| `example.battery.runtime` | 18000 | 18000–21600 | — | — | s of use | adjusted (was 14400) | A lead-acid battery gives 5 to 6 hours of constant use ([GEW08]) |
| `example.battery.chargeTime` | 5400 | 1800–28800 | — | — | s | within range | Half an hour ([BRM25]) to two hours ([Z25]) for fast charging; 8 hours for lead-acid ([GEW08]) |

[Z25] Zhen, L. et al. (2025). *IISE Transactions*. https://doi.org/10.1080/24725854.2025.2468722

## Delivery stops (`openflow3d/delivery`)

`DEFAULT_DELIVERY_TIMING`: the handling times of the stop-by-stop unload of a
load plan (docs/delivery.md). Seconds unless shown. The low and high columns
are `DELIVERY_TIMING_PRESETS.fast` and `.slow` (for the walking speed, the
fast preset is the high one). A trip's size and distance depend on the stop,
not on how fast people work, so both presets keep the defaults.

| Key | Default | Published range | Low | High | Unit | Status | Source |
|---|---:|---|---:|---:|---|---|---|
| `delivery.park` | 120 | 33–175 | 40 | 175 | s | within range | [K21] Table 4.1: parking at a loading bay 40 s mean (max 165), at the curb 33 s; [DG20] cruising for parking 2.3 min a trip on average |
| `delivery.door` | 20 | 3–75 | 6 | 75 | s | within range | [K21] Table 4.1: open the cargo compartment, mean 20 s, 3 to 75 s (opening only; the default is open and close) |
| `delivery.handle` | 5 | 5–10 | 5 | 10 | s per case | within range | [N96]: 6 lifts a minute observed for cases of 22 lb (two at a time) to 57.5 lb, so 5 to 10 s a case |
| `delivery.rehandle` | 10 | — | 10 | 20 | s per case | assumption | No measured figure found. Off and back on is two lifts, which at the [N96] lift rate is 10 to 20 s; the presets use that |
| `delivery.palletMove` | 45 | — | 25 | 90 | s per pallet | assumption | No open source found for taking a blocking pallet out of a trailer and putting it back; presets about half and double |
| `delivery.trips.cases` | 8 | — | 8 | 8 | cases a trip | assumption | Depends on the goods. [N96]: a loaded hand truck with its goods can exceed 350 lb (159 kg) |
| `delivery.trips.kg` | 120 | 0–159 | 120 | 120 | kg a trip | within range | [N96]: hand truck and load can exceed 350 lb (159 kg); [HSE] gives push and pull force guidelines, not a load limit |
| `delivery.trips.distance` | 20 | — | 20 | 20 | m | assumption | The walk from the truck to the drop point is the stop's own; measure it |
| `delivery.trips.speed` | 1 | 0.9–1.3 | 0.9 | 1.3 | m/s | within range | [B20] trolley pushing, mean 1.05 m/s (sd 0.3) for 24 to 72 kg; 0.9 to 1.3 m/s classed as a normal walk |
| `delivery.trips.drop` | 15 | 11–116 | 11 | 57 | s a trip | within range | [K21] Table 4.1: unload goods at the receiver, mean 57 s (sd 59, min 11); signing for goods, mean 55 s, comes on top |

For a check of a whole stop: published dwell times of delivery trucks at a
stop are 12 to 32 minutes on average ([DC17]: mean 30, median 20 min at mall
loading bays; [K21]: mean 16.4, median 12.3 min in a city centre).

[K21] Kim, H. (2021). *Modeling of Urban Freight Deliveries: Operational Performance at the Final 50 Feet*. PhD dissertation, University of Washington. https://digital.lib.washington.edu/researchworks/items/86153a0f-d177-4fda-b1f8-77ff2ef22f10/full<br>
[DG20] Dalla Chiara, G., Goodchild, A. (2020). Do commercial vehicles cruise for parking? Empirical evidence from Seattle. *Transport Policy* 97, 26–36. https://www.osti.gov/pages/biblio/1638326<br>
[DC17] Dalla Chiara, G., Cheah, L. (2017). Data stories from urban loading bays. *European Transport Research Review* 9, 50. https://doi.org/10.1007/s12544-017-0267-3<br>
[N96] NIOSH (1996). *Ergonomic Interventions for the Soft Drink Beverage Delivery Industry*. DHHS (NIOSH) Publication 96-109. https://stacks.cdc.gov/view/cdc/6389<br>
[HSE] Health and Safety Executive (UK). *Doing a push/pull risk assessment*. https://www.hse.gov.uk/msd/pushpull/assessment.htm<br>
[B20] Botti, L., Galizia, F. C., Mora, C., Zecchi, A. (2020). Biomechanical and physiological analysis of pushing and pulling trolleys. *Applied Ergonomics* 85, 103080. https://doi.org/10.1016/j.apergo.2020.103080

## Grid carbon intensity

There is **no default**: without `carbon`, a report has no CO₂ figures. The
examples in these docs use 250 g CO₂ per kWh, an invented round figure. For
scale, recent official averages:

| Grid | g CO₂ per kWh | Year | Source |
|---|---:|---|---|
| United Kingdom | 131 generated, 144 consumed | 2025 | [DESNZ26] |
| European Union (27) | 187 | 2024 | [EEA] |
| United States | 348 (350 CO₂e) | 2023 | [EGRID] (767.2 lb/MWh) |
| World | 445 | 2024 | [IEA25] |

So 250 sits inside the 131–445 spread; use your own grid's figure, by hour if
you have it.

[DESNZ26] Department for Energy Security and Net Zero (2026). *Greenhouse gas reporting: conversion factors 2026, methodology paper*, Table 9. https://assets.publishing.service.gov.uk/media/6a2940543b15d05a7ce3202e/2026-GHG-conversion-factors-methodology-report.pdf<br>
[EEA] European Environment Agency. *Greenhouse gas emission intensity of electricity generation* (indicator). https://www.eea.europa.eu/en/analysis/indicators/greenhouse-gas-emission-intensity-of-1-1783671782/greenhouse-gas-emission-intensity-of-electricity-generation<br>
[EGRID] US Environmental Protection Agency. *eGRID2023 summary data* (revision 2, June 2025). https://www.epa.gov/egrid/summary-data<br>
[IEA25] International Energy Agency (2025). *Electricity 2025: Emissions*. https://www.iea.org/reports/electricity-2025/emissions
