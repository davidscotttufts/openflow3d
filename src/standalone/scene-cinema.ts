// Runtime for pages made by `openflow3d build --cinema`: scene.js with a cinema
// script (camera path, sky, trucks, cutaway: src/cinema), and the evidence
// panel for a page that also carries a proof or equipment records.
import { loadModels } from '../three/models.js';
import { mountScene } from './mount.js';
import { serveEmbed } from '../embed/scene-side.js';
import { showEvidence } from './evidence.js';
import { showFilm } from './film.js';
import type { SceneData } from './scene-data.js';

const node = document.getElementById('of3d-scene');
if (!node?.textContent) throw new Error('openflow3d: no embedded scene');
const q = new URLSearchParams(location.search);
const data = JSON.parse(node.textContent) as SceneData;
mountScene(data, { capture: q.has('capture'), loadModels, embed: serveEmbed, cinema: showFilm, ...(data.proof || data.equipment ? { evidence: showEvidence } : {}) });
if (q.has('embed')) document.body.classList.add('capture');
