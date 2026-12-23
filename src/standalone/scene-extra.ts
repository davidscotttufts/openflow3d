// Runtime for pages made by `openflow3d build` whose scenario has stacker cranes,
// cube-grid storage or tugger trains (openflow3d/equipment-extra): scene-evidence.js
// (scene.js with the evidence panel and the equipment card, for a proof or
// equipment records) plus their builders and renderers, so scene.js and
// openflow3d.js stay as small as they were.
import { loadModels } from '../three/models.js';
import { mountScene } from './mount.js';
import { serveEmbed } from '../embed/scene-side.js';
import { showEvidence } from './evidence.js';
import { registerEquipmentExtraPages } from '../equipment-extra/pages.js';
import type { SceneData } from './scene-data.js';

registerEquipmentExtraPages();
const node = document.getElementById('of3d-scene');
if (!node?.textContent) throw new Error('openflow3d: no embedded scene');
const q = new URLSearchParams(location.search);
mountScene(JSON.parse(node.textContent) as SceneData, { capture: q.has('capture'), loadModels, embed: serveEmbed, evidence: showEvidence });
if (q.has('embed')) document.body.classList.add('capture');
