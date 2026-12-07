// A small goods-to-person system, run headless for one simulated hour.
// Storage aisle -> conveyor -> two pick stations -> back into storage.
// Run with:  npm run build && node examples/headless.mjs
import { Path, Simulation, Station, StorageAisle, vec3 } from '../dist/core/index.js';

const sim = new Simulation({ seed: 42 });

const aisle = new StorageAisle(sim, {
  id: 'aisle',
  position: vec3(0, 0, 0),
  levels: 8,
  bays: 30,
  lifts: 2,
});

// Returning totes run back into the aisle's infeed.
const back = sim.track({
  id: 'back',
  path: Path.from(vec3(12, 0.8, 3)).straight(2).arc(1, -90).straight(1).arc(1.6, -90).straight(15).build(),
  speed: 1.2,
});
back.connect(aisle);

// Two pick stations on spurs off the outbound line.
const stations = [0, 1].map(
  (i) =>
    new Station(sim, {
      id: `pick${i + 1}`,
      position: vec3(6 + i * 4, 0.8, 2),
      processTime: () => sim.rng.range(5, 9), // seconds per tote
      output: back,
      onDone: (tote) => {
        tote.dest = null;
        sim.metrics.mark('picks', sim.time);
      },
    }),
);
const spurs = stations.map((st, i) =>
  sim.track({ id: `spur${i + 1}`, path: Path.line(vec3(6 + i * 4, 0.8, 0.4), vec3(6 + i * 4, 0.8, 2)) }).connect(st),
);
const line2 = sim
  .track({ id: 'out2', path: Path.line(vec3(6, 0.8, 0.4), vec3(10, 0.8, 0.4)), speed: 1.2 })
  .connect(spurs[1]);
const line1 = sim
  .track({ id: 'out1', path: Path.line(vec3(-1, 0.8, 0.4), vec3(6, 0.8, 0.4)), speed: 1.2 })
  .connect(spurs[0], line2);
aisle.output = line1;

// 1,500 totes in storage, with 200 SKUs.
aisle.fill(1500, (i) => ({ kind: 'tote', data: { sku: `SKU-${i % 200}` } }));

// Keep each station's queue topped up: at most 4 totes on their way to each station.
const onTheWay = (st) => {
  let n = 0;
  for (const l of sim.loads) if (l.dest === st.id && l.holder !== st) n++;
  return n;
};
const tick = () => {
  for (const st of stations) {
    for (let n = onTheWay(st); n < 4; n++) {
      const sku = `SKU-${sim.rng.int(0, 199)}`;
      if (!aisle.retrieveWhere((l) => l.data.sku === sku, st.id)) break;
    }
  }
  sim.schedule(1, tick);
};
tick();

sim.run(3600);

const pct = (x) => `${(x * 100).toFixed(0)}%`;
console.log(`Simulated ${sim.time.toFixed(0)} s in seed ${sim.seed}`);
console.log(`Picks per hour (last 10 min): ${sim.metrics.ratePerHour('picks', sim.time).toFixed(0)}`);
console.log(`Totes retrieved: ${sim.metrics.count('aisle.retrieved')}, stored: ${sim.metrics.count('aisle.stored')}`);
for (const st of stations) console.log(`${st.id} utilisation: ${pct(st.utilisation())}`);
console.log(`Lift utilisation: ${pct(aisle.liftUtilisation(0))} in, ${pct(aisle.liftUtilisation(1))} out`);
console.log(
  `Shuttle utilisation by level: ${Array.from({ length: aisle.levels }, (_, l) => pct(aisle.shuttleUtilisation(l))).join(' ')}`,
);
