// Runtime for pages made by `openflow3d build --cameras`: scene-evidence.js
// plus the site's cameras (openflow3d/cameras): click a camera, or pick it in
// the keyboard list, to see what it sees; "All cameras" shows them as a grid.
// The page builder picks it only for pages with cameras, and has already left
// out sensitive cameras unless asked (--include-sensitive-cameras).
import { loadModels } from '../three/models.js';
import { mountScene } from './mount.js';
import { serveEmbed } from '../embed/scene-side.js';
import { showEvidence } from './evidence.js';
import { showCameras } from './cameras-ui.js';
import type { SceneData } from './scene-data.js';

const node = document.getElementById('of3d-scene');
if (!node?.textContent) throw new Error('openflow3d: no embedded scene');
const q = new URLSearchParams(location.search);
const data = JSON.parse(node.textContent) as SceneData;
const view = mountScene(data, { capture: q.has('capture'), loadModels, embed: serveEmbed, evidence: showEvidence });
if (q.has('embed')) document.body.classList.add('capture');
showCameras(view, data, q.has('capture'));
