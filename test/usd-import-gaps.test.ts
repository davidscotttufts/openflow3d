// Gaps from a host app's import work: a workstation's own side is not a missing node, the
// layout importUsd gives goes straight into layoutToScenario, and shapes of no known kind are
// counted (and outlined when asked) instead of vanishing from the plan.
import { describe, expect, it } from 'vitest';
import { layoutToScenario } from '../src/scenario/layout.js';
import { validateScenario } from '../src/scenario/validate.js';
import { exportAnimatedUSD } from '../src/usd/index.js';
import { importUsd } from '../src/usd/import/index.js';

const cube = (name: string, at = '(0, 1, 0)') => `#usda 1.0\n(\n    metersPerUnit = 1\n    upAxis = "Y"\n)\n\ndef Cube "${name}"\n{\n    double size = 2\n    double3 xformOp:translate = ${at}\n    uniform token[] xformOpOrder = ["xformOp:translate"]\n}\n`;

describe('importUsd: a workstation and its sides', () => {
  it('reports no missing node for the side a workstation makes (ws1.source)', () => {
    const scenario = { version: 1, nodes: [
      { id: 'ws1', type: 'workstation', position: [0, 0.8, 0], pickTime: 4, sourceOutput: 'out', orderOutput: 'out' },
      { id: 'out', type: 'sink' },
    ] };
    expect(validateScenario(scenario)).toEqual([]);
    const r = importUsd(exportAnimatedUSD(scenario as never, { start: 0, end: 1, fps: 1, scenario: true }).usda);
    expect(r.problems).toEqual([]);
    expect(r.scenario?.nodes.map((n) => n.id)).toEqual(['ws1', 'out']);
  });

  it('still reports a node prim with no spec that no workstation makes', () => {
    const scenario = { version: 1, nodes: [{ id: 'a', type: 'station', position: [0, 0.8, 0], processTime: 1 }, { id: 'out', type: 'sink' }] };
    const usda = exportAnimatedUSD(scenario as never, { start: 0, end: 1, fps: 1, scenario: true }).usda;
    // Another node prim, tagged but with no spec: a side of a workstation that isn't there.
    const extra = usda.replace(/\n$/, '') + '\n\ndef Xform "ghost"\n{\n    custom string openflow3d:node = "ws9.source"\n}\n';
    const r = importUsd(extra);
    expect(r.problems.filter((p) => p.severity === 'error').map((p) => p.message)).toEqual([expect.stringMatching(/1 node prim without openflow3d:spec \(ws9\.source\)/)]);
  });
});

describe('layoutToScenario takes the layout importUsd gives', () => {
  it('passes over building and nodes', () => {
    const { layout } = importUsd(cube('column_1'));
    expect(layout.building.obstacles).toHaveLength(1);
    const s = layoutToScenario(layout);
    expect(s.nodes).toEqual(layoutToScenario({ conveyors: layout.conveyors, stations: layout.stations }).nodes);
  });

  it('a layout with conveyors and stations comes out the same with or without building and nodes', () => {
    const plain = { conveyors: [{ points: [[0, 0], [6, 0]] as [number, number][] }], stations: [{ at: [8, 0] as [number, number] }] };
    expect(layoutToScenario({ ...plain, building: { bounds: { min: [0, 0], max: [0, 0] }, storeys: [], obstacles: [], doors: [], zones: [] }, nodes: [] } as never)).toEqual(layoutToScenario(plain));
  });

  it('still refuses a misspelt key', () => {
    expect(() => layoutToScenario({ conveyors: [], statoins: [] } as never)).toThrow(/unknown key "statoins"/);
  });
});

describe('importUsd: shapes of no known kind', () => {
  it('counts them in a warning and keeps them off the plan by default', () => {
    const r = importUsd(cube('machine_1'));
    expect(r.layout.building.obstacles).toHaveLength(0);
    expect(r.backdrop?.meshes.some((m) => m.kind === 'other')).toBe(true);
    expect(r.problems).toEqual([{ path: '/', severity: 'warning', message: expect.stringMatching(/^1 static mesh of no known kind .* set otherObstacles: true/) }]);
  });

  it('outlines them as obstacles of kind "other" with otherObstacles: true', () => {
    const r = importUsd(cube('machine_1', '(4, 1, -3)'), { otherObstacles: true });
    expect(r.problems).toEqual([]);
    expect(r.layout.building.obstacles).toHaveLength(1);
    const o = r.layout.building.obstacles[0]!;
    expect(o).toMatchObject({ kind: 'other', name: 'machine_1', bottom: 0, top: 2 });
    const xs = o.outlines[0]!.map((p) => p[0]), ys = o.outlines[0]!.map((p) => p[1]);
    expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]).toEqual([3, 5, 2, 4]);
  });

  it('a column is unchanged, with or without the option', () => {
    for (const otherObstacles of [false, true]) {
      const r = importUsd(cube('column_1'), { otherObstacles });
      expect(r.layout.building.obstacles.map((o) => o.kind)).toEqual(['column']);
      expect(r.problems).toEqual([]);
    }
  });

  it('refuses a misspelt option', () => {
    expect(() => importUsd(cube('machine_1'), { otherObstacle: true } as never)).toThrow(/otherObstacle/);
  });
});
