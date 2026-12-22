// An invented site with cameras of each kind (openflow3d/cameras): click a
// camera (or Tab to the list of cameras) to glide into its view, Back or
// Escape to return; "All cameras" shows every camera small; "Coverage" tints
// the floor with what the cameras see and lists the blind spots.
import { Timeline } from '../../src/core/index.js';
import { buildScenario } from '../../src/scenario/build.js';
import { FlowView } from '../../src/three/index.js';
import { attachCameras, cameraCoverage, everySeenBy, openCameraGrid, visibilityMatrix, type CameraVisibility } from '../../src/cameras/index.js';
import { cameraSiteCameras, cameraSiteScenario } from '../cameras/site.js';

const scenario = cameraSiteScenario();
const file = cameraSiteCameras();
const timeline = new Timeline((sim) => buildScenario(sim, scenario), { seed: 7 });
const view = new FlowView({ container: document.getElementById('view')!, source: timeline, speed: 2 });
const matrix = visibilityMatrix(file, view.sim);
const cams = attachCameras(view, file, {
  scenario,
  // What each camera sees, read out in the keyboard list.
  describe: (c) => {
    const sees = matrix.cameras.find((m) => m.id === c.id)?.sees ?? [];
    return sees.length ? `sees ${sees.slice(0, 4).join(', ')}${sees.length > 4 ? '…' : ''}` : null;
  },
});
Object.assign(globalThis, { view, cams });

const out = document.getElementById('out')!;
document.getElementById('grid')!.onclick = () => openCameraGrid(cams);
(document.getElementById('vis') as HTMLSelectElement).onchange = (e) => cams.setVisibility((e.target as HTMLSelectElement).value as CameraVisibility);
const cover = document.getElementById('cover')!;
cover.onclick = () => {
  const on = cover.getAttribute('aria-pressed') !== 'true';
  cover.setAttribute('aria-pressed', String(on));
  if (!on) {
    cams.showCoverage(null);
    out.textContent = '';
    return;
  }
  // Rays from each camera to each 0.5 m floor cell, blocked by the racks, beds, tables and the wall.
  const r = cameraCoverage(file, { sim: view.sim });
  cams.showCoverage(r);
  const lifts = everySeenBy(matrix, 2, 'lift');
  const zones = r.zones.map((z) => `${z.name}: ${Math.round(z.share * 100)}% seen, ${Math.round(z.twice * 100)}% by two or more`);
  const spots = r.blindSpots.slice(0, 3).map((b) => `${b.area} m² near (${b.centre[0].toFixed(1)}, ${b.centre[1].toFixed(1)})`);
  out.replaceChildren(
    ...[...zones, `Largest blind spots: ${spots.join('; ') || 'none'}`, lifts.ok ? 'Every lift is seen by two cameras.' : `Lifts seen by fewer than two cameras: ${lifts.short.map((s) => s.id).join(', ')}`].map((t) => {
      const p = document.createElement('p');
      p.textContent = t;
      return p;
    }),
  );
};
