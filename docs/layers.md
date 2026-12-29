# Layers, see-through, measuring and the site on the map

`openflow3d/layers` adds the tools for looking at a busy 3D view: switch groups
of things on and off together, see through a building model, measure a
distance, and place the site at its real latitude and longitude.

- **Layers:** a `LayerSet` names groups of objects (equipment, loads, the heat
  map, the floor, and anything you add: tracks, areas, sensors, a building
  model) and shows or hides each group in one go. `flowViewLayers(view)` finds a
  `FlowView`'s own groups; `layerBar` puts a row of toggle buttons on the page.
- **A building model** (walls, roof, columns from an IFC or OpenUSD import, or
  your own meshes) can be drawn in its own colours, one plain solid colour, or
  see-through, with `setBuildingMode`.
- **Measuring:** `measureTool` measures between two clicks on the floor.
  `floorPoint` and `measure` do the maths for your own tools.
- **The site on the earth:** a site file
  ([`schema/site-v1.json`](../schema/site-v1.json)) gives the latitude and
  longitude of the plan's origin and which way the plan faces. Plan metres
  then turn into latitude and longitude and back. `groundImage` lays a map or
  aerial image of your own under the site. No map service is called.

The module is experimental (v1.x): it may change in a minor release, with a
CHANGELOG note. It is not part of `openflow3d.js` or any page bundle. A
`FlowView` now names its equipment, loads and heat map groups (`equipment`,
`loads`, `heat`) so the layers can find them; nothing else about it changes.

## Layers and the bar

<!-- ts-prelude
import type { Group } from 'three';
import type { AreasLayer } from 'openflow3d/areas/three';
import type { FlowView } from 'openflow3d/three';
import type { TracksLayer } from 'openflow3d/tracks/three';
declare const view: FlowView;
declare const tracksLayer: TracksLayer, areasLayer: AreasLayer;
declare const buildingGroup: Group;
declare const label: HTMLElement;
-->

```ts
import { FlowView } from 'openflow3d/three';
import { flowViewLayers, layerBar } from 'openflow3d/layers';
import { TracksLayer } from 'openflow3d/tracks/three';
import { AreasLayer } from 'openflow3d/areas/three';

const layers = flowViewLayers(view); // equipment, loads, heat map, floor
layers.add('tracks', 'Tracks', tracksLayer.group);
layers.add('areas', 'Areas', areasLayer.group);
const removeBar = layerBar(document.querySelector('#layers')!, layers);

layers.show('heat', false);
const saved = layers.state(); // { equipment: true, loads: true, heat: false, … }
layers.restore(saved);
```

The bar is a toolbar of buttons with `aria-pressed`, so screen readers say
which layers are on; it follows changes made in code too, including layers
added or removed after it is made (`layers.onListChange(fn)` tells you of those).

## See-through building

```ts
import { setBuildingMode } from 'openflow3d/layers';

setBuildingMode([buildingGroup], 'transparent'); // or 'solid', or 'color' for its own materials
```

## Measuring

```ts run
import { measure } from 'openflow3d/layers';

console.log(measure({ x: 0, z: 0 }, { x: 30, z: 40 })); // { distance: 50, floor: 50, dx: 30, dz: 40 }
```

```ts
import { measureTool } from 'openflow3d/layers';

const stop = measureTool(view.renderer.domElement, view.camera, (m) => {
  label.textContent = m ? `${m.floor.toFixed(2)} m` : 'Click two points on the floor';
});
```

A third click starts a new measurement; Escape clears it. Pass
`() => view.camera` in place of the camera to follow a change of view, and
`{ floorAt: (click) => ({ x, z }) }` as a fourth argument to give the points
yourself (a plan drawn over the canvas, say).

## The site on the earth

```ts run
import { latLonToPlan, planToLatLon, validateSite, type SiteFile } from 'openflow3d/layers';

// An invented site: the plan's origin at 52.0° N 5.0° E, its +x axis pointing
// 120° (east-south-east).
const site: SiteFile = { site: 1, name: 'Invented site', lat: 52.0, lon: 5.0, bearingX: 120 };
console.log(validateSite(site)); // []

const gate = planToLatLon(site, 150, -40);
console.log(gate.lat.toFixed(6), gate.lon.toFixed(6));
const back = latLonToPlan(site, gate.lat, gate.lon);
console.log(back.x.toFixed(3), back.z.toFixed(3)); // 150.000 -40.000
```

`bearingX` is the compass bearing of the plan's +x axis in degrees clockwise
from true north; the default, 90, has +x pointing east and so +z south. The
conversion uses the flat plane touching the WGS 84 ellipsoid at the origin
(east, north, up, by way of earth-centred coordinates): the plan is that plane,
so distances on it are true distances. A point of the plan is matched with the
ground under it, which over 3 km sits about 0.7 m below the plane; across the
site, east and north stay within a millimetre of the exact conversion.

```ts
import { TextureLoader } from 'three';
import { groundImage } from 'openflow3d/layers';

// An image you have the right to use, covering 400 × 300 m centred on the plan's (100, 50).
const tex = await new TextureLoader().loadAsync('/site-aerial.jpg');
view.scene.add(groundImage({ texture: tex, x: 100, z: 50, width: 400, depth: 300, rotation: -30 }));
```
