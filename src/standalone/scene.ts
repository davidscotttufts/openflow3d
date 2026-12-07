// Runtime for pages made by `openflow3d build`: reads the embedded scene, shows
// it, and installs window.render(t) for frame-by-frame capture. No network.
import { mountScene } from './mount.js';
import type { SceneData } from './scene-data.js';

const node = document.getElementById('of3d-scene');
if (!node?.textContent) throw new Error('openflow3d: no embedded scene');
const q = new URLSearchParams(location.search);
mountScene(JSON.parse(node.textContent) as SceneData, { capture: q.has('capture') });
if (q.has('embed')) document.body.classList.add('capture');
