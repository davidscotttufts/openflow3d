import { describe, expect, it } from 'vitest';
import { dxfToLayout, layoutToScenario, runScenario, validateScenario } from '../src/core/index.js';

// A tiny DXF in millimetres: an infeed (two touching lines and an arc) to a
// pick station, and an outfeed from the station; a block for the station.
const dxf = (entities: string[]) =>
  ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', ...entities.flatMap((e) => e.split('|')), '0', 'ENDSEC', '0', 'EOF'].join('\n');
const line = (layer: string, x1: number, y1: number, x2: number, y2: number) => `0|LINE|8|${layer}|10|${x1}|20|${y1}|11|${x2}|21|${y2}`;
const station = (x: number, y: number) => `0|INSERT|8|PICK_STATIONS|2|STN|10|${x}|20|${y}|50|0`;
const poly = (layer: string, pts: [number, number][]) => `0|LWPOLYLINE|8|${layer}|90|${pts.length}|70|0|${pts.map(([x, y]) => `10|${x}|20|${y}`).join('|')}`;

describe('layout import', () => {
  it('reads a DXF plan in mm: joins touching pieces, finds stations, builds a running scenario', () => {
    const text = dxf([
      line('CONVEYOR', 0, 0, 4000, 0),
      line('CONVEYOR', 4000, 0, 8000, 0),
      station(9000, 0),
      poly('CONVEYOR', [[9000, -1000], [9000, -5000], [0, -5000]]),
      line('WALLS', 0, 0, 100000, 0),
    ]);
    const layout = dxfToLayout(text);
    expect(layout.conveyors).toHaveLength(2);
    expect(layout.conveyors[0]!.points).toEqual([[0, 0], [4, 0], [8, 0]]);
    expect(layout.stations).toEqual([{ at: [9, 0], yaw: -0 }]);
    const spec = layoutToScenario(layout, { processTime: 20 });
    expect(validateScenario(spec)).toEqual([]);
    const ids = spec.nodes.map((n) => `${n.type}:${n.id}`);
    expect(ids).toEqual(['track:conveyor1', 'source:conveyor1-in', 'track:conveyor2', 'station:station1', 'sink:sink']);
    expect(spec.nodes.find((n) => n.id === 'station1')).toMatchObject({ output: 'conveyor2', position: [9, 0.8, -0] });
    const { sim } = runScenario(spec, { duration: 1800 });
    expect(sim.metrics.count('sink.consumed')).toBeGreaterThan(20);
  });

  it('joins a branch that ends on the side of another conveyor as a merge', () => {
    const spec = layoutToScenario({
      conveyors: [
        { points: [[0, 0], [20, 0]] },
        { points: [[10, 6], [10, 0.2]] },
      ],
      stations: [],
    });
    expect(validateScenario(spec)).toEqual([]);
    // The main line is split at the merge; both halves meet the branch there.
    expect(spec.nodes.find((n) => n.id === 'conveyor1')).toMatchObject({ exits: ['conveyor1b'] });
    expect(spec.nodes.find((n) => n.id === 'conveyor2')).toMatchObject({ exits: ['conveyor1b'] });
    expect(spec.nodes.find((n) => n.id === 'conveyor1b')).toMatchObject({ path: { start: [10, 0.8, -0] }, exits: ['sink'] });
    expect(spec.nodes.filter((n) => n.type === 'source').map((n) => n.id)).toEqual(['conveyor1-in', 'conveyor2-in']);
    const { sim } = runScenario(spec, { duration: 1800 });
    expect(sim.metrics.count('sink.consumed')).toBeGreaterThan(80);
  });
});
