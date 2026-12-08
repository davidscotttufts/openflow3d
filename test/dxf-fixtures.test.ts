import { describe, expect, it } from 'vitest';
import { dxfToLayout, layoutToScenario, parseDxf, validateScenario } from '../src/core/index.js';

const mod = (m: string) => import(m) as Promise<any>;
const { readFileSync } = await mod('node:fs');
const dir = new URL('./fixtures/dxf/', import.meta.url);
const text = (f: string): string => readFileSync(new URL(f, dir), 'latin1');
const r = (x: number) => Math.round(x * 1000) / 1000 + 0; // + 0 turns -0 into 0

describe('DXF import: golden fixtures', () => {
  for (const name of ['left-turn', 'right-turn', 'r12-polyline']) {
    it(`${name}.dxf matches its golden layout and makes a valid scenario`, () => {
      const layout = dxfToLayout(text(`${name}.dxf`));
      const got = { conveyors: layout.conveyors.map((c) => ({ points: c.points.map((p) => [r(p[0]), r(p[1])]) })), stations: layout.stations.map((s) => ({ ...s, yaw: s.yaw === undefined ? undefined : r(s.yaw) })) };
      const golden = JSON.parse(text(`${name}.layout.json`));
      expect(got).toEqual(golden);
      expect(validateScenario(layoutToScenario(layout))).toEqual([]);
    });
  }

  it('joins a clockwise bend (an ARC is stored counter-clockwise) into one conveyor that runs the drawn way', () => {
    const layout = dxfToLayout(text('right-turn.dxf'));
    expect(layout.conveyors).toHaveLength(1);
    const pts = layout.conveyors[0]!.points;
    expect(pts[0]).toEqual([0, 0]);
    expect(pts[pts.length - 1]).toEqual([15, -15]);
    expect(layoutToScenario(layout).nodes.filter((n) => n.type === 'source')).toHaveLength(1);
  });

  it('reads an R12 POLYLINE/VERTEX/SEQEND (CRLF, mm) as one conveyor, without the dummy first point', () => {
    const layout = dxfToLayout(text('r12-polyline.dxf'));
    expect(layout.conveyors[0]!.points).toEqual([[0, 0], [4, 0], [8, 0]]);
    expect(layout.stations).toHaveLength(1);
  });

  it('says plainly that binary DXF and DWG are not supported', () => {
    expect(() => parseDxf(text('binary.dxf'))).toThrow(/binary DXF.*not supported/);
    expect(() => dxfToLayout(text('drawing.dwg'))).toThrow(/DWG file \(AC1032\); DWG is not supported/);
  });
});
