// Runtime for pages made by `openflow3d build` that carry a proof or equipment
// records: scene.js plus the evidence panel and the equipment card
// (src/standalone/evidence.ts). The page builder picks it only for such pages.
import { loadModels } from '../three/models.js';
import { mountScene } from './mount.js';
import { serveEmbed } from '../embed/scene-side.js';
import { showEvidence } from './evidence.js';
import type { SceneData } from './scene-data.js';

const node = document.getElementById('of3d-scene');
if (!node?.textContent) throw new Error('openflow3d: no embedded scene');
const q = new URLSearchParams(location.search);
mountScene(JSON.parse(node.textContent) as SceneData, { capture: q.has('capture'), loadModels, embed: serveEmbed, evidence: showEvidence });
if (q.has('embed')) document.body.classList.add('capture');
