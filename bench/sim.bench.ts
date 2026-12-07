import { Simulation } from '../src/core/index.js';
import { bigLayout } from './big.js';

const sim = new Simulation({ seed: 1 });
bigLayout(sim, { lines: Number(process.env.LINES ?? 40), loadsPerLine: Number(process.env.PER ?? 520) });
let t = performance.now();
sim.run(200);
console.log(`warm-up 200 s: ${(performance.now() - t).toFixed(0)} ms, loads ${sim.loadCount}, dt ${sim.dt}`);
t = performance.now();
const steps = 200;
for (let i = 0; i < steps; i++) sim.step();
const ms = (performance.now() - t) / steps;
t = performance.now();
let n = 0;
for (let i = 0; i < 20; i++) sim.forEachLoad(() => n++);
console.log(`loads ${sim.loadCount}: ${ms.toFixed(2)} ms per step; poses ${((performance.now() - t) / 20).toFixed(2)} ms per pass`);
