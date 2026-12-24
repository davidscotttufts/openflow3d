// The cameras on a built page (scene-cameras.js, scene-extra-site.js): click a
// camera, or pick it in the keyboard list, to see what it sees; "All cameras"
// shows them as a grid.
import { CameraLayer } from '../cameras/three.js';
import { openCameraGrid } from '../cameras/grid.js';
import type { FlowView } from '../three/view.js';
import type { SceneData } from './scene-data.js';

/** Add the page's cameras to `view`, with the grid button (none when capturing). */
export function showCameras(view: FlowView, data: SceneData, capture: boolean): void {
  // Checked when the page was built (validateCameras), so the page carries no validator.
  if (data.cameras?.list.length) {
    const layer = new CameraLayer(view, data.cameras, {});
    (globalThis as { cameras?: CameraLayer }).cameras = layer;
    if (!capture) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = layer.strings.gridLabel;
      b.setAttribute('style', 'position:absolute;right:10px;bottom:10px;z-index:6;font:13px system-ui,sans-serif;border:1px solid #c9d1da;background:#fff;border-radius:6px;padding:5px 10px;cursor:pointer');
      b.addEventListener('click', () => openCameraGrid(layer));
      view.renderer.domElement.parentElement!.append(b);
    }
  }
}
