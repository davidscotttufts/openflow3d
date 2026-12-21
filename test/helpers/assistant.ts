// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

/** A small line: cartons from a source along a conveyor to a pack station, then out. */
export const line = (capacity = 1, rate = 120): Loose => ({
  version: 1,
  name: 'Small pack line',
  seed: 1,
  duration: 1800,
  nodes: [
    { type: 'source', id: 'in', output: 'belt', rate, load: { kind: 'carton', length: 0.6, width: 0.4, height: 0.3, dest: 'pack' } },
    { type: 'track', id: 'belt', path: { start: [0, 0.8, 0], segments: [{ to: [8, 0.8, 0] }] }, speed: 1, exits: ['pack'] },
    { type: 'station', id: 'pack', position: [8.6, 0.8, 0], capacity, processTime: { uniform: [30, 40] }, output: 'out' },
    { type: 'sink', id: 'out' },
  ],
  kpis: [
    { name: 'Packed / h', rate: 'out.consumed' },
    { name: 'Pack busy', utilisation: 'pack' },
  ],
});
