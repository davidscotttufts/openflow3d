// Runtime of the hosted viewer page (view.html): shows the scenario carried in
// the link's fragment (see link.ts) with the real engine. The page makes no
// network requests; the fragment never leaves the browser. Everything shown
// from the link is set as text, never parsed as HTML.
import { VERSION } from '../core/index.js';
import { validateOperations } from '../operations/validate.js';
import { validateScenario } from '../scenario/validate.js';
import { LINK_LIMITS, LinkError, decodeSceneLink, overLinkBudget } from './link.js';
import { extraRefusal } from './extra-refusal.js';
import { mountScene } from './mount.js';
import type { SceneData } from './scene-data.js';
import { siteParts } from './site-parts.js';

/** A message over the view: role=alert for errors, role=status for notices. */
function say(text: string, kind: 'error' | 'notice'): HTMLElement {
  const box = document.createElement('div');
  box.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  box.className = `of3d-link-${kind}`;
  box.style.cssText = `position:absolute;left:16px;right:16px;${kind === 'error' ? 'top:16px' : 'bottom:16px'};padding:12px 14px;border-radius:8px;font:13px system-ui;${
    kind === 'error' ? 'background:#b4232318;color:#b42323' : 'background:#11161c14;color:inherit'
  }`;
  box.textContent = text;
  document.body.append(box);
  return box;
}

const HELP = 'This page shows an openflow3d scenario carried in its link, as made by the openflow3d MCP server (show_scenario).';

/** Read the fragment and show its scene, or say why not. Resolves to what was shown. */
export async function showFromLink(hash: string = location.hash): Promise<'shown' | 'error'> {
  let link;
  try {
    link = await decodeSceneLink(hash);
  } catch (e) {
    say(e instanceof LinkError && e.code === 'empty' ? `${HELP} This link has none.` : e instanceof Error ? e.message : String(e), 'error');
    return 'error';
  }
  const extra = extraRefusal(link.scenario);
  if (extra) {
    say(extra, 'error');
    return 'error';
  }
  // Every check the engine makes of a scenario, its limits included, before anything runs.
  let issues = validateScenario(link.scenario);
  let what = 'scenario';
  if (!issues.length && link.operations) {
    issues = validateOperations(link.operations, link.scenario);
    what = 'operations file';
  }
  if (issues.length) {
    const shown = issues.slice(0, 3).map((i) => `${i.path}: ${i.message}`.slice(0, 300));
    say(`The ${what} in this link is not valid: ${shown.join('; ')}${issues.length > 3 ? ` (and ${issues.length - 3} more)` : ''}`, 'error');
    return 'error';
  }
  // Then the work it asks for (memory, moving parts, warm-up), from the spec, before anything is built.
  const heavy = overLinkBudget(link.scenario, undefined, link.operations);
  if (heavy) {
    say(heavy, 'error');
    return 'error';
  }
  if (link.version !== undefined && link.version !== VERSION)
    say(`This link was made by openflow3d ${link.version}; this page runs ${VERSION}. The scenario plays, but its timings and figures may differ from those the server reported.`, 'notice');
  // Never cut inside a character such as an emoji (a lone half of a surrogate pair).
  const title = (link.title || String(link.scenario.name ?? '') || 'Simulation').slice(0, LINK_LIMITS.maxTitle).replace(/[\uD800-\uDBFF]$/, '');
  const data = { title, scenario: link.scenario, operations: link.operations, view: { autoplay: true } } as unknown as SceneData;
  try {
    mountScene(data, data.operations && { site: siteParts(data) });
  } catch (e) {
    say(`The scenario could not be shown: ${e instanceof Error ? e.message : String(e)}`, 'error');
    return 'error';
  }
  return 'shown';
}

if (typeof window !== 'undefined') {
  void showFromLink();
  // A new scenario in the same tab: start again from the new link.
  window.addEventListener('hashchange', () => location.reload());
}
