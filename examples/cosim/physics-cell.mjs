#!/usr/bin/env node
// The curve cell of docs/cosim.md: openflow3d runs the flow, a topple check
// runs beside it as a co-simulation participant, and the two are coupled by a
// Gauss-Seidel master with event-aware stepping (each carton is checked as it
// reaches the curve). Three runs of 10 minutes: the curve at 2 m/s, at 1.5 m/s,
// and at 2 m/s with the check's recommended speed fed back to the curve.
//
//   npm run build && node examples/cosim/physics-cell.mjs
//
// The check is a rule of thumb (a quasi-static rigid box; see docs/cosim.md for
// its assumptions). Real validation needs a physics tool or tests on the line.
import { readFileSync } from 'node:fs';
import { CoSimulation, SimParticipant, ToppleCheck } from '../../dist/cosim/index.js';

const here = (f) => new URL(f, import.meta.url);
const scenario = JSON.parse(readFileSync(here('curve-cell.json'), 'utf8'));
const cellModel = JSON.parse(readFileSync(here('curve-cell.cosim.json'), 'utf8'));

async function run(curveSpeed, feedback) {
  const model = { ...cellModel, variables: cellModel.variables.map((v) => (v.name === 'curve.speed' ? { ...v, start: curveSpeed } : v)) };
  const plant = new SimParticipant({ name: 'plant', model, scenario });
  const radius = plant.getValues(['curve.radius'])['curve.radius'];
  const check = new ToppleCheck('topple', { place: { kind: 'curve', radius }, nominalSpeed: curveSpeed });
  const wire = (a, b) => ({ from: `plant.${a}`, to: `topple.${b}` });
  const connections = [
    wire('curve.entered', 'entered'),
    wire('curve.lastWidth', 'width'),
    wire('curve.lastHeight', 'height'),
    wire('curve.lastSpeed', 'speed'),
    wire('infeed.entered', 'aheadEntered'),
    wire('infeed.lastWidth', 'aheadWidth'),
    wire('infeed.lastHeight', 'aheadHeight'),
  ];
  if (feedback) connections.push({ from: 'topple.recommendedSpeed', to: 'plant.curve.speed' });
  const co = new CoSimulation({ participants: [plant, check], connections, stepSize: 1, eventAware: true });
  await co.initialize();
  await co.run(600);
  const v = await co.get(['topple.checked', 'topple.toppled', 'topple.slid', 'plant.out.consumed']);
  await co.terminate();
  return { radius, ...v, steps: co.stats.steps };
}

console.log('Curve cell, 600 s, radius from the track:');
for (const [speed, feedback] of [
  [2, false],
  [1.5, false],
  [2, true],
]) {
  const r = await run(speed, feedback);
  console.log(
    `  curve ${speed} m/s${feedback ? ', slowed by the check' : ''}: ${r['topple.checked']} cartons checked, ${r['topple.toppled']} would tip, ${r['topple.slid']} would slide; ${r['plant.out.consumed']} left the cell (${r.steps} communication steps, r = ${r.radius.toFixed(2)} m)`,
  );
}
