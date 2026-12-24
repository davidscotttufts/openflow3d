// Runtime for pages made by `openflow3d build` whose scenario has stacker cranes,
// cube-grid storage or tugger trains (openflow3d/equipment-extra) and that also
// carry cameras, a film or an operations file: those pages' parts plus the extra
// equipment's builders and renderers, in one script, so scene-cameras.js,
// scene-cinema.js and the operations scripts stay as small as they were.
import { loadModels } from '../three/models.js';
import { mountScene } from './mount.js';
import { serveEmbed } from '../embed/scene-side.js';
import { showEvidence } from './evidence.js';
import { showFilm } from './film.js';
import { mountSite } from './site-page.js';
import { showCameras } from './cameras-ui.js';
import { registerEquipmentExtraPages } from '../equipment-extra/pages.js';
import type { SceneData } from './scene-data.js';

registerEquipmentExtraPages();
const node = document.getElementById('of3d-scene');
if (!node?.textContent) throw new Error('openflow3d: no embedded scene');
const q = new URLSearchParams(location.search);
const data = JSON.parse(node.textContent) as SceneData;
const cinema = data.cinema ? { cinema: showFilm } : {};
const view = data.operations
  ? mountSite(cinema)
  : mountScene(data, { capture: q.has('capture'), loadModels, embed: serveEmbed, ...cinema, ...(data.proof || data.equipment ? { evidence: showEvidence } : {}) });
if (!data.operations && q.has('embed')) document.body.classList.add('capture');
showCameras(view, data, q.has('capture'));
