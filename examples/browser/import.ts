// From a drawing and a hall model to a running layout: an invented CAD plan
// (ASCII DXF, made in this page) read with dxfToLayout, its layers listed with
// dxfLayers and what the import made of it reported; an invented hall in
// OpenUSD (made in this page) read with openflow3d/usd/import into walls,
// columns and racks as obstacles and a 3D backdrop; buildingIssues checks the
// imported conveyors against them; and the scenario runs in the 3D view in
// the hall. `npm run demo` builds it into site/import.html.
import * as THREE from 'three';
import { type ScenarioSpec, scenarioTimeline } from '../../src/core/index.js';
import { type DxfImportReport, type DxfLayerRole, dxfLayers, dxfToLayout, layoutToScenario } from '../../src/scenario/index.js';
import { importUsd } from '../../src/usd/import/index.js';
import { backdropObject, buildingIssues } from '../../src/ifc/index.js';
import { FlowView } from '../../src/three/index.js';

// ---------------------------------------------------------------- the drawing
// Plan coordinates in metres, as a CAD program would have them: x east, y north.
type Ent = string[];
let handle = 0x2a;
const ent = (type: string, layer: string, ...pairs: (string | number)[]): Ent => {
  const h = (handle++).toString(16).toUpperCase();
  return ['0', type, '5', h, '8', layer, ...pairs.map(String)];
};
const line = (layer: string, [x1, y1]: number[], [x2, y2]: number[]) => ent('LINE', layer, 10, x1!, 20, y1!, 30, 0, 11, x2!, 21, y2!, 31, 0);
const arc = (layer: string, [cx, cy]: number[], r: number, a0: number, a1: number) => ent('ARC', layer, 10, cx!, 20, cy!, 30, 0, 40, r, 50, a0, 51, a1);
const poly = (layer: string, pts: number[][]) => ent('LWPOLYLINE', layer, 90, pts.length, 70, 0, ...pts.flatMap(([x, y]) => [10, x!, 20, y!]));
const circle = (layer: string, [x, y]: number[], r: number) => ent('CIRCLE', layer, 10, x!, 20, y!, 30, 0, 40, r);
const entities: Ent[] = [
  // The main line, drawn in two pieces end to start, into the pack bench.
  line('CONV-MAIN', [2, 12], [16, 12]),
  poly('CONV-MAIN', [[16, 12], [24, 12], [31, 12]]),
  // A second infeed: a straight, a bend drawn as an arc, and a run into the main line.
  line('CONV-FEED', [2, 4], [10, 4]),
  arc('CONV-FEED', [10, 8], 4, 270, 360),
  line('CONV-FEED', [14, 8], [14, 12]),
  // A third infeed from the north side.
  line('CONV-FEED', [20, 20], [20, 12]),
  circle('PACK-STN', [32, 12], 0.6),
  // The architect's walls and a dimension: on other layers, so left out.
  line('A-WALL', [0, 0], [40, 0]),
  line('A-WALL', [40, 0], [40, 24]),
  line('A-WALL', [40, 24], [0, 24]),
  line('A-WALL', [0, 24], [0, 0]),
  line('DIMS', [0, -2], [40, -2]),
];
const dxf = ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '6', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES', ...entities.flat(), '0', 'ENDSEC', '0', 'EOF', ''].join('\n');

// ---------------------------------------------------------------- the hall, in OpenUSD
// Z up, metres; plan x and y as in the drawing. Walls, columns and racks by name.
const cube = (name: string, [x0, y0, z0]: number[], [x1, y1, z1]: number[], [r, g, b]: number[]) => `    def Cube "${name}"
    {
        double size = 1
        color3f[] primvars:displayColor = [(${r}, ${g}, ${b})]
        double3 xformOp:translate = (${(x0! + x1!) / 2}, ${(y0! + y1!) / 2}, ${(z0! + z1!) / 2})
        double3 xformOp:scale = (${x1! - x0!}, ${y1! - y0!}, ${z1! - z0!})
        uniform token[] xformOpOrder = ["xformOp:translate", "xformOp:scale"]
    }`;
const WALL = [0.86, 0.87, 0.85];
const STEEL = [0.32, 0.36, 0.42];
const RACK = [0.85, 0.45, 0.16];
// No south wall: the side the camera looks in from.
const prims: string[] = [
  cube('wall_north', [0, 23.8, 0], [40, 24, 4], WALL),
  cube('wall_west', [0, 0, 0], [0.2, 24, 4], WALL),
  cube('wall_east', [39.8, 0, 0], [40, 24, 4], WALL),
];
for (const x of [10, 20, 30]) for (const y of [8, 16]) prims.push(cube(`column_${x}_${y}`, [x - 0.2, y - 0.2, 0], [x + 0.2, y + 0.2, 8], STEEL));
prims.push(cube('rack_south', [24, 2, 0], [38, 5.5, 6], RACK), cube('rack_north', [24, 18.5, 0], [38, 22, 6], RACK));
const usda = `#usda 1.0
(
    metersPerUnit = 1
    upAxis = "Z"
)

def Xform "Hall"
{
${prims.join('\n')}
}
`;

// ---------------------------------------------------------------- import
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const roles: Record<string, DxfLayerRole> = {};
const layerRows = dxfLayers(dxf);
let report: DxfImportReport | undefined;
let view: FlowView | undefined;
const hall = importUsd(usda);
const backdrop = backdropObject(hall.backdrop!, THREE);
const obstacleKinds = hall.layout.building.obstacles.reduce<Record<string, number>>((a, o) => ((a[o.kind] = (a[o.kind] ?? 0) + 1), a), {});
$('usd').textContent = `${hall.stage.upAxis}-up stage, ${hall.stage.metersPerUnit} m per unit: ${Object.entries(obstacleKinds).map(([k, n]) => `${n} ${k}${n === 1 ? '' : 's'}`).join(', ')} as obstacles on the plan; ${hall.counts.triangles} triangles in the backdrop; ${hall.problems.length ? `${hall.problems.length} problems` : 'no problems'}.`;

function run(): void {
  const layout = dxfToLayout(dxf, { layers: roles, stableIds: true, onReport: (r) => (report = r) });
  const scenario = layoutToScenario(layout, { name: 'Imported plan', processTime: 20, rate: 300 }) as ScenarioSpec;
  const r = report!;
  $('report').textContent = `${r.entities} entities: ${r.pieces} conveyor pieces joined into ${r.conveyors} conveyor${r.conveyors === 1 ? '' : 's'} (${r.piecesPerConveyor.join(' + ')} pieces), ${r.stations} station${r.stations === 1 ? '' : 's'}, ${r.skipped} skipped; ${scenario.nodes.length} scenario nodes: ${scenario.nodes.map((n) => n.id).join(', ')}.`;
  // The layer table: each layer with what the import took it as; change it and run again.
  $('layers').replaceChildren(
    ...layerRows.map((l) => {
      const tr = document.createElement('tr');
      const sel = document.createElement('select');
      sel.setAttribute('aria-label', `Layer ${l.name} is taken as`);
      for (const role of ['conveyor', 'station', 'none'] as const) sel.append(new Option(role, role, false, (r.layers[l.name] ?? 'none') === role));
      sel.addEventListener('change', () => {
        roles[l.name] = sel.value as DxfLayerRole;
        run();
      });
      const cells = [l.name, Object.entries(l.types).map(([t, n]) => `${n} ${t}`).join(', ')].map((t) => Object.assign(document.createElement('td'), { textContent: t }));
      const last = document.createElement('td');
      last.append(sel);
      tr.append(...cells, last);
      return tr;
    }),
  );
  const issues = buildingIssues(scenario, hall.layout.building);
  $('issues').textContent = issues.length ? issues.map((i) => `${i.id}: ${i.message}`).join('; ') : 'No conveyor or station runs through a wall, a column or a rack of the hall.';
  backdrop.removeFromParent();
  view?.dispose();
  view = new FlowView({ container: $('view'), source: scenarioTimeline(scenario), speed: 4, lighting: 'studio' });
  view.scene.add(backdrop);
  view.setCamera({ x: 2, y: 30, z: 26 }, { x: 20, y: 0, z: -12 });
  Object.assign(globalThis, { view });
}
run();

const link = (id: string, text: string, name: string) => {
  const a = $<HTMLAnchorElement>(id);
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  a.download = name;
};
link('get-dxf', dxf, 'invented-plan.dxf');
link('get-usda', usda, 'invented-hall.usda');
