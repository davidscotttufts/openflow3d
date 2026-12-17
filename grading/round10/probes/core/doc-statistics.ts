import { replicateScenario } from '../dist/core/index.js';

const line = {
  version: 1,
  nodes: [
    { type: 'source', id: 'in', output: 'belt', interval: { exp: 10 } },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ straight: 20 }] }, exits: ['pick'] },
    { type: 'station', id: 'pick', position: [21, 0.8, 0], processTime: { uniform: [6, 10] }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [
    { name: 'Totes / h', rate: 'out.consumed' },
    { name: 'Time in system (s)', mean: 'out.timeInSystem' },
    { name: 'Picker busy', utilisation: 'pick' },
  ],
};
const r = replicateScenario(line, { seeds: [1, 2, 3], duration: 2 * 3600, warmup: 1800 });
console.log(r.kpis.map((k, i) => `${k}: ${r.summary[i]!.mean.toFixed(2)} ± ${r.summary[i]!.half.toFixed(2)}`).join('\n'));
