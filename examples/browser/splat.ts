// A splat backdrop of the building behind the goods-to-person layout
// (openflow3d/splat, docs/splat.md). The "capture" is an invented hall made
// in this page (examples/splat/hall.ts): no real building, nothing
// downloaded. It is in other units and turned, as a phone capture would be,
// and lined up from points picked with a few centimetres of error; the side
// panel shows each point's residual. The renderer (@sparkjsdev/spark) is
// bundled into this page by scripts/build-demo.mjs.
import * as spark from '@sparkjsdev/spark';
import { scenarioTimeline } from '../../src/core/index.js';
import { type SplatBackdrop, type SplatPlanMode, encodeSplatFile, loadSplatBackdrop, readSplatAlignment } from '../../src/splat/index.js';
import { FlowView, type ViewMode } from '../../src/three/index.js';
import { goodsToPersonSpec } from '../scenarios/goods-to-person.js';
import alignmentFile from '../splat/hall-alignment.json';
import { capturedHall } from '../splat/hall.js';

document.body.innerHTML = `
<div id="bar">
  <div class="group" role="group" aria-label="View"><button id="v-orbit" aria-pressed="true">3D</button><button id="v-plan" aria-pressed="false">Plan</button></div>
  <div class="group"><label><input id="on" type="checkbox" checked> Backdrop</label></div>
  <div class="group"><label>Opacity <input id="opacity" type="range" min="0" max="1" step="0.05" value="0.9"></label></div>
  <div class="group"><label>In plan <select id="plan"><option value="fade" selected>fade</option><option value="hide">hide</option><option value="show">show</option></select></label></div>
  <div class="group"><label><input id="crop" type="checkbox" checked> Cut away outside and roof</label></div>
  <div class="group"><label>Most splats <select id="cap"><option>5000</option><option>20000</option><option selected>1500000</option></select></label></div>
  <div class="group"><button id="reload">Load again</button><button id="cancel" disabled>Cancel</button><progress id="progress" max="1" value="0"></progress><span id="status">Loading…</span></div>
</div>
<div class="pane"><div id="view"></div></div>
<div class="pane" id="side"><h2>Alignment</h2><p id="fit"></p><table><thead><tr><th>Point</th><th class="num">Error</th></tr></thead><tbody id="pairs"></tbody></table>
<p style="margin-top:10px">The hall is invented: 60,000 splats made in this page. Clicks still pick totes and equipment through it.</p></div>`;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const view = new FlowView({ container: $('view'), source: scenarioTimeline(goodsToPersonSpec()) });
const alignment = readSplatAlignment(alignmentFile);
const bytes = encodeSplatFile(capturedHall(60_000), 'ply');

$('fit').textContent = `Solved from ${alignment.pairs?.length ?? 0} picked points: scale ${alignment.transform.scale.toFixed(3)} m per unit, rms error ${(alignment.rms * 100).toFixed(1)} cm, worst ${(alignment.max * 100).toFixed(1)} cm.`;
$('pairs').innerHTML = (alignment.pairs ?? []).map((p, i) => `<tr><td>${p.label ?? `point ${i + 1}`}</td><td class="num">${(alignment.residuals[i]! * 100).toFixed(1)} cm</td></tr>`).join('');

let backdrop: SplatBackdrop | null = null;
let controller: AbortController | null = null;
const status = (t: string) => ($('status').textContent = t);
const describe = () => {
  if (!backdrop) return;
  const s = backdrop.stats;
  status(`${s.shown.toLocaleString('en')} of ${s.total.toLocaleString('en')} splats shown${s.capped ? ' (capped)' : ''}`);
};

async function load() {
  backdrop?.dispose();
  backdrop = null;
  controller = new AbortController();
  ($('cancel') as HTMLButtonElement).disabled = false;
  ($('reload') as HTMLButtonElement).disabled = true;
  try {
    backdrop = await loadSplatBackdrop(view, bytes, {
      spark,
      fileName: 'hall.ply',
      alignment,
      crop: ($('crop') as HTMLInputElement).checked ? (alignment.crop ?? null) : null,
      opacity: Number(($('opacity') as HTMLInputElement).value),
      visible: ($('on') as HTMLInputElement).checked,
      plan: ($('plan') as HTMLSelectElement).value as SplatPlanMode,
      maxSplats: Number(($('cap') as HTMLSelectElement).value),
      signal: controller.signal,
      onProgress: (p) => {
        ($('progress') as HTMLProgressElement).value = p.fraction;
        status(`${p.phase}…`);
      },
    });
    describe();
  } catch (e) {
    status(e instanceof Error ? `${e.name}: ${e.message}` : String(e));
  } finally {
    controller = null;
    ($('cancel') as HTMLButtonElement).disabled = true;
    ($('reload') as HTMLButtonElement).disabled = false;
  }
}

for (const mode of ['orbit', 'plan'] as ViewMode[])
  $(`v-${mode}`).addEventListener('click', () => {
    view.setView(mode);
    for (const m of ['orbit', 'plan']) $(`v-${m}`).setAttribute('aria-pressed', String(m === mode));
  });
$('on').addEventListener('change', (e) => backdrop && (backdrop.visible = (e.target as HTMLInputElement).checked));
$('opacity').addEventListener('input', (e) => backdrop && (backdrop.opacity = Number((e.target as HTMLInputElement).value)));
$('plan').addEventListener('change', (e) => backdrop && (backdrop.plan = (e.target as HTMLSelectElement).value as SplatPlanMode));
$('crop').addEventListener('change', async (e) => {
  if (!backdrop) return;
  await backdrop.setCrop((e.target as HTMLInputElement).checked ? (alignment.crop ?? null) : null);
  describe();
});
$('cap').addEventListener('change', async (e) => {
  if (!backdrop) return;
  await backdrop.setCaps({ maxSplats: Number((e.target as HTMLSelectElement).value) });
  describe();
});
$('reload').addEventListener('click', () => void load());
$('cancel').addEventListener('click', () => controller?.abort());
// For capture tools and checks: the view and the backdrop.
(window as unknown as { splatDemo: unknown }).splatDemo = { view, get backdrop() { return backdrop; } };
void load();
