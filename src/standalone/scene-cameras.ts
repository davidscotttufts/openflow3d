// Runtime for pages made by `openflow3d build --cameras`: scene-evidence.js
// plus the site's cameras (openflow3d/cameras): click a camera, or pick it in
// the keyboard list, to see what it sees; "All cameras" shows them as a grid.
// The page builder picks it only for pages with cameras, and has already left
// out sensitive cameras unless asked (--include-sensitive-cameras).
import { loadModels } from '../three/models.js';
import { mountScene } from './mount.js';
import { serveEmbed } from '../embed/scene-side.js';
import { showEvidence } from './evidence.js';
import { CameraLayer } from '../cameras/three.js';
import { openCameraGrid } from '../cameras/grid.js';
import type { SceneData } from './scene-data.js';

const node = document.getElementById('of3d-scene');
if (!node?.textContent) throw new Error('openflow3d: no embedded scene');
const q = new URLSearchParams(location.search);
const data = JSON.parse(node.textContent) as SceneData;
const view = mountScene(data, { capture: q.has('capture'), loadModels, embed: serveEmbed, evidence: showEvidence });
if (q.has('embed')) document.body.classList.add('capture');
// Checked when the page was built (validateCameras), so the page carries no validator.
if (data.cameras?.list.length) {
  const layer = new CameraLayer(view, data.cameras, {});
  (globalThis as { cameras?: CameraLayer }).cameras = layer;
  if (!q.has('capture')) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = layer.strings.gridLabel;
    b.setAttribute('style', 'position:absolute;right:10px;top:10px;z-index:6;font:13px system-ui,sans-serif;border:1px solid #c9d1da;background:#fff;border-radius:6px;padding:5px 10px;cursor:pointer');
    b.addEventListener('click', () => openCameraGrid(layer));
    view.renderer.domElement.parentElement!.append(b);
  }
}
