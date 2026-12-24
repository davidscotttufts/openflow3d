// A page that runs a scenario with its operations file (booked trucks, people
// picking, shifts). For scene-operations.js and scene-operations-cinema.js.
import { serveEmbed } from '../embed/scene-side.js';
import { buildSite } from '../operations/build-site.js';
import { loadModels } from '../three/models.js';
import { showEvidence } from './evidence.js';
import type { FlowView } from '../three/view.js';
import { type MountOptions, mountScene } from './mount.js';
import type { SceneData } from './scene-data.js';
import { siteParts } from './site-parts.js';

/** Show the page's scene; `more` adds the cinema script, for a page that has one. Gives the view. */
export function mountSite(more: Pick<MountOptions, 'cinema'> = {}): FlowView {
  const node = document.getElementById('of3d-scene');
  if (!node?.textContent) throw new Error('openflow3d: no embedded scene');
  const q = new URLSearchParams(location.search);
  const data = JSON.parse(node.textContent) as SceneData;

  const view = mountScene(data, {
    ...more,
    capture: q.has('capture'),
    loadModels,
    embed: serveEmbed,
    ...(data.proof || data.equipment ? { evidence: (d, view, t) => showEvidence(d, view, t, (sim, spec) => buildSite(sim, spec, data.operations!)) } : {}),
    site: siteParts(data),
  });
  if (q.has('embed')) document.body.classList.add('capture');
  return view;
}
