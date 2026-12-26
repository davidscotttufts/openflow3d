// Writes the example scenario JSON files and the JSON Schema from their TypeScript sources.
import { build } from 'esbuild';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'node_modules/.cache/gen-scenarios.mjs');
await build({
  stdin: {
    contents: `export { goodsToPersonSpec } from './examples/scenarios/goods-to-person.ts';
               export { distributionCentreSpec } from './examples/scenarios/distribution-centre.ts';
               export { fulfilmentCentreSpec } from './examples/scenarios/fulfilment-centre.ts';
               export { scenarioJsonSchema } from './src/scenario/schema.ts';
               export { describeScenarioSchema } from './src/scenario/schema-help.ts';
               import './src/core/equipment/storage-bands.ts'; // adds shuttle.changeLift to the described schema (Node only)
               export { liftGroupRules } from './src/core/lift-groups.ts'; // adds liftGroups to the described schema (an export, so the bundle keeps it)
               export { cinemaJsonSchema } from './src/cinema/schema.ts';
               export { operationsJsonSchema } from './src/operations/schema.ts';
               export { capacityCurveJsonSchema } from './src/network/schema.ts';
               export { composeJsonSchema } from './src/compose/schema.ts';
               export { projectJsonSchema } from './src/project/schema.ts';
               export { libraryJsonSchema } from './src/library/schema.ts';
               export { rigJsonSchema } from './src/rig/schema.ts';
               export { sdJsonSchema } from './src/sd/schema.ts';
               export { tagPositionsJsonSchema, tagMapJsonSchema, tracksJsonSchema } from './src/tracks/schema.ts';
               export { areasJsonSchema, areaFiguresJsonSchema } from './src/areas/schema.ts';
               export { buildingJsonSchema, buildingReadingsJsonSchema } from './src/building/schema.ts';
               export { siteJsonSchema } from './src/layers/schema.ts';
               export { camerasJsonSchema } from './src/cameras/schema.ts';
               export { controllerStatesJsonSchema, controllerMapJsonSchema } from './src/live/schema.ts';
               export { bridgeMapJsonSchema } from './src/live/node/schema.ts';
               export { armJsonSchema } from './src/kinematics/schema.ts';
               export { bundleJsonSchema } from './src/bundle/schema.ts';
               export { wmsEventsJsonSchema, wmsMapJsonSchema } from './src/operations/wms-schema.ts';
               export { emulatorTestsJsonSchema } from './src/emulate/schema.ts';
               export { cosimModelJsonSchema } from './src/cosim/schema.ts';
               export { scenarioExtraJsonSchema } from './src/equipment-extra/schema.ts';
               export { twinArtifactJsonSchema } from './src/twin/schema.ts';
               export { timelineJsonSchema } from './src/timeline/schema.ts';
               export { filmCentreSpec, filmCentreScript } from './examples/cinema/film.ts';
               export { splatAlignmentJsonSchema, makeSplatAlignment } from './src/splat/index.ts';
               export { pickedPairs, HALL_CROP } from './examples/splat/hall.ts';
               export { tileManifestJsonSchema } from './src/three/tiles.ts';`,
    resolveDir: root,
    loader: 'ts',
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  outfile: out,
  logLevel: 'error',
});
const { scenarioExtraJsonSchema, twinArtifactJsonSchema, goodsToPersonSpec, distributionCentreSpec, fulfilmentCentreSpec, scenarioJsonSchema, describeScenarioSchema, cinemaJsonSchema, operationsJsonSchema, composeJsonSchema, rigJsonSchema, sdJsonSchema, tagPositionsJsonSchema, tagMapJsonSchema, tracksJsonSchema, areasJsonSchema, areaFiguresJsonSchema, buildingJsonSchema, buildingReadingsJsonSchema, siteJsonSchema, capacityCurveJsonSchema, controllerStatesJsonSchema, controllerMapJsonSchema, bridgeMapJsonSchema, armJsonSchema, bundleJsonSchema, wmsEventsJsonSchema, wmsMapJsonSchema, camerasJsonSchema, emulatorTestsJsonSchema, cosimModelJsonSchema, filmCentreSpec, filmCentreScript, splatAlignmentJsonSchema, makeSplatAlignment, pickedPairs, HALL_CROP, tileManifestJsonSchema, libraryJsonSchema, projectJsonSchema, timelineJsonSchema } = await import(pathToFileURL(out).href);
const schemaRef = '../../schema/scenario-v1.json';
const write = (file, spec) => writeFileSync(join(root, file), `${JSON.stringify({ $schema: schemaRef, ...spec }, null, 2)}\n`);

write('examples/scenarios/goods-to-person.json', goodsToPersonSpec());
write('examples/scenarios/goods-to-person-5-stations.json', { ...goodsToPersonSpec({ stations: 5 }), name: 'Goods-to-person, 5 stations' });
write('examples/scenarios/goods-to-person-failures.json', {
  ...goodsToPersonSpec({
    failures: [
      { target: 'pick2', at: 900, duration: 600 },
      { target: 'aisle/shuttle/3', at: 1200, duration: 900 },
      { target: 'aisle/lift/0', mtbf: { exp: 1800 }, mttr: { uniform: [120, 300] } },
    ],
  }),
  name: 'Goods-to-person, with failures',
});
write('examples/scenarios/distribution-centre.json', distributionCentreSpec());
write('examples/scenarios/distribution-centre-failures.json', {
  ...distributionCentreSpec({
    failures: [
      { target: 'sorter/chute/1', at: 1800, duration: 900 },
      { target: 'forklifts/vehicle/0', mtbf: { exp: 3600 }, mttr: { uniform: [300, 600] } },
    ],
  }),
  name: 'Distribution centre, with failures',
});
write('examples/scenarios/fulfilment-centre.json', fulfilmentCentreSpec());
// With the descriptions (units, defaults) that the MCP scenario_schema tool and `openflow3d schema` give too.
writeFileSync(join(root, 'schema/scenario-v1.json'), `${JSON.stringify(describeScenarioSchema(scenarioJsonSchema), null, 2)}\n`);
// The cinema demo: its scenario, and the film of it (docs/cinema.md).
write('examples/cinema/distribution-centre.json', filmCentreSpec());
writeFileSync(join(root, 'examples/cinema/distribution-centre-film.json'), `${JSON.stringify({ $schema: '../../schema/cinema-v1.json', ...filmCentreScript() }, null, 2)}\n`);
writeFileSync(join(root, 'schema/cinema-v1.json'), `${JSON.stringify(cinemaJsonSchema, null, 2)}\n`);
writeFileSync(join(root, 'schema/operations-v1.json'), `${JSON.stringify(operationsJsonSchema, null, 2)}\n`);
// System dynamics models (docs/system-dynamics.md).
writeFileSync(join(root, 'schema/sd-v1.json'), `${JSON.stringify(sdJsonSchema, null, 2)}\n`);
writeFileSync(join(root, 'schema/tag-positions-v1.json'), `${JSON.stringify(tagPositionsJsonSchema, null, 2)}\n`);
writeFileSync(join(root, 'schema/tag-map-v1.json'), `${JSON.stringify(tagMapJsonSchema, null, 2)}\n`);
writeFileSync(join(root, 'schema/tracks-v1.json'), `${JSON.stringify(tracksJsonSchema, null, 2)}\n`);
writeFileSync(join(root, 'schema/areas-v1.json'), `${JSON.stringify(areasJsonSchema, null, 2)}\n`);
writeFileSync(join(root, 'schema/area-figures-v1.json'), `${JSON.stringify(areaFiguresJsonSchema, null, 2)}\n`);
writeFileSync(join(root, 'schema/building-v1.json'), `${JSON.stringify(buildingJsonSchema, null, 2)}\n`);
writeFileSync(join(root, 'schema/building-readings-v1.json'), `${JSON.stringify(buildingReadingsJsonSchema, null, 2)}\n`);
writeFileSync(join(root, 'schema/site-v1.json'), `${JSON.stringify(siteJsonSchema, null, 2)}\n`);
// Scenario fragments and sites (docs/compose.md).
writeFileSync(join(root, 'schema/compose-v1.json'), `${JSON.stringify(composeJsonSchema, null, 2)}\n`);
// Project manifests (docs/project.md).
writeFileSync(join(root, 'schema/project-v1.json'), `${JSON.stringify(projectJsonSchema, null, 2)}\n`);
// Libraries of bricks (docs/library.md).
writeFileSync(join(root, 'schema/library-v1.json'), `${JSON.stringify(libraryJsonSchema, null, 2)}\n`);
// Rigs: which parts of a model move (docs/rig.md).
writeFileSync(join(root, 'schema/rig-v1.json'), `${JSON.stringify(rigJsonSchema, null, 2)}\n`);
writeFileSync(join(root, 'schema/capacity-curve-v1.json'), `${JSON.stringify(capacityCurveJsonSchema, null, 2)}\n`);
writeFileSync(join(root, 'schema/cameras-v1.json'), `${JSON.stringify(camerasJsonSchema, null, 2)}\n`);
// Live controller data (docs/live-conveyor.md): the messages and the mapping file.
writeFileSync(join(root, 'schema/controller-states-v1.json'), `${JSON.stringify(controllerStatesJsonSchema, null, 2)}\n`);
writeFileSync(join(root, 'schema/controller-map-v1.json'), `${JSON.stringify(controllerMapJsonSchema, null, 2)}\n`);
// The bridge map of the Modbus TCP and OPC UA PubSub bridges (docs/live-bridges.md).
writeFileSync(join(root, 'schema/bridge-map-v1.json'), `${JSON.stringify(bridgeMapJsonSchema, null, 2)}\n`);
// Robot arms (docs/kinematics.md): the arm file.
writeFileSync(join(root, 'schema/arm-v1.json'), `${JSON.stringify(armJsonSchema, null, 2)}\n`);
// Signed model bundles (docs/bundles.md).
writeFileSync(join(root, 'schema/bundle-v1.json'), `${JSON.stringify(bundleJsonSchema, null, 2)}\n`);
// Warehouse event feeds for LiveSite (docs/live-site.md): the events and their mapping file.
writeFileSync(join(root, 'schema/wms-events-v1.json'), `${JSON.stringify(wmsEventsJsonSchema, null, 2)}\n`);
writeFileSync(join(root, 'schema/wms-map-v1.json'), `${JSON.stringify(wmsMapJsonSchema, null, 2)}\n`);
// The splat alignment sidecar (docs/splat.md), and the example page's file.
writeFileSync(join(root, 'schema/splat-alignment-v1.json'), `${JSON.stringify(splatAlignmentJsonSchema, null, 2)}\n`);
const hallAlignment = makeSplatAlignment({ pairs: pickedPairs(), crop: HALL_CROP, splat: 'synthetic hall (made in examples/splat/hall.ts)', note: 'An invented hall, not a real capture.' });
writeFileSync(join(root, 'examples/splat/hall-alignment.json'), `${JSON.stringify({ ...hallAlignment, $schema: '../../schema/splat-alignment-v1.json' }, null, 2)}\n`);
writeFileSync(join(root, 'schema/emulator-tests-v1.json'), `${JSON.stringify(emulatorTestsJsonSchema, null, 2)}\n`);
// A co-simulation participant's model description (docs/cosim.md).
writeFileSync(join(root, 'schema/cosim-model-v1.json'), `${JSON.stringify(cosimModelJsonSchema, null, 2)}\n`);
// Scenarios with stacker cranes, cube-grid storage or tugger trains (openflow3d/equipment-extra, docs/equipment-extra.md).
writeFileSync(join(root, 'schema/scenario-extra-v1.json'), `${JSON.stringify(describeScenarioSchema(scenarioExtraJsonSchema()), null, 2)}\n`);
// The twin artifact an OpenWOP host stores and openwop-viewer.js shows (docs/twin.md).
writeFileSync(join(root, 'schema/twin-artifact-v1.json'), `${JSON.stringify(twinArtifactJsonSchema, null, 2)}\n`);
// Whole-plant models in tiles (openflow3d/three/imported, docs/assets.md).
writeFileSync(join(root, 'schema/tiles-v1.json'), `${JSON.stringify(tileManifestJsonSchema, null, 2)}\n`);
// Timelines of keyframed values (docs/timeline.md).
writeFileSync(join(root, 'schema/timeline-v1.json'), `${JSON.stringify(timelineJsonSchema, null, 2)}\n`);
console.log('wrote examples/scenarios/*.json, schema/scenario-v1.json, schema/cinema-v1.json, schema/operations-v1.json, schema/compose-v1.json, schema/rig-v1.json, schema/sd-v1.json, schema/capacity-curve-v1.json, schema/cameras-v1.json, schema/controller-{states,map}-v1.json, schema/bridge-map-v1.json, schema/arm-v1.json, schema/bundle-v1.json, schema/wms-{events,map}-v1.json, schema/splat-alignment-v1.json, schema/emulator-tests-v1.json, schema/cosim-model-v1.json, schema/scenario-extra-v1.json, schema/twin-artifact-v1.json, examples/splat/hall-alignment.json, schema/tiles-v1.json, schema/library-v1.json, schema/project-v1.json, schema/timeline-v1.json');
