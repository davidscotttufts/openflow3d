// Read the invented hall in small-hall.ifc (IFC4, millimetres), lay a conveyor
// line into it, and check the line against the building.
// Needs the optional package web-ifc (npm install web-ifc@0.0.79).
// Run with:  npm run build && node examples/ifc/import.mjs [out-folder]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { layoutToScenario } from '../../dist/core/index.js';
import { backdropGlb, buildingIssues, importIfc } from '../../dist/ifc/index.js';

const out = process.argv[2] ?? 'ifc-out';
mkdirSync(out, { recursive: true });
const { layout, backdrop, unit, georeference } = await importIfc(readFileSync(new URL('./small-hall.ifc', import.meta.url)));
const { building, ...plan } = layout;
console.log(`read in ${unit.name}s; map position ${georeference?.eastings} E, ${georeference?.northings} N`);
for (const z of building.zones) console.log(`zone ${z.number} ${z.name}: ${z.area} m²`);
for (const d of building.doors) console.log(`door ${d.name}: ${d.width} x ${d.height} m${d.dock ? `, dock door (by ${d.dockBy})` : ''}`);

// A line from the dock door into the hall: 4 m in, then east past both columns.
plan.conveyors.push({ id: 'infeed', points: [[5.5, 0.6], [5.5, 5], [18, 5]] });
const scenario = layoutToScenario(plan, { name: 'Small hall' });
for (const i of buildingIssues(scenario, building)) console.log(`⚠ ${i.id}: ${i.message}`);

writeFileSync(join(out, 'small-hall.layout.json'), `${JSON.stringify(layout, null, 1)}\n`);
writeFileSync(join(out, 'small-hall.glb'), backdropGlb(backdrop));
writeFileSync(join(out, 'small-hall.scenario.json'), `${JSON.stringify(scenario, null, 1)}\n`);
console.log(`wrote ${out}/small-hall.layout.json, small-hall.glb (${backdrop.triangles} triangles) and small-hall.scenario.json`);
