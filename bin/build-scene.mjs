// `openflow3d build`: scenario JSON (+ models) → one self-contained HTML file.
import { existsSync, readFileSync } from 'node:fs';

/** The bundle's third-party licence notices (three.js and others, MIT), kept in the page as a comment. */
function legal(runtimePath) {
  const p = `${runtimePath}.LEGAL.txt`;
  if (!existsSync(p)) return '';
  return `\n/*! ${readFileSync(p, 'utf8').replace(/\*\//g, '* /').replace(/<\/script/gi, '<\\/script').trim()} */\n`;
}
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkModelSlots, inspectGltf } from '../dist/assets/index.js';
import { Simulation, buildScenario, validateScenario } from '../dist/core/index.js';

const here = dirname(fileURLToPath(import.meta.url));

// The values FlowView accepts (kept equal to src/three's lists by a test).
export const LIGHTING_PRESETS = ['daylight', 'studio', 'warehouse', 'flat'];
export const HEAT_KINDS = ['congestion', 'utilisation'];
export const VIEW_MODES = ['orbit', 'plan', 'ride'];

/** Throws on view settings FlowView would reject at page load (better at build time). */
export function checkViewOptions(view = {}) {
  const bad = [];
  if (view.lighting != null && !LIGHTING_PRESETS.includes(view.lighting)) bad.push(`lighting must be one of ${LIGHTING_PRESETS.join(', ')}, not "${view.lighting}"`);
  if (view.heat != null && !HEAT_KINDS.includes(view.heat)) bad.push(`heat must be one of ${HEAT_KINDS.join(', ')}, not "${view.heat}"`);
  if (view.view != null && !VIEW_MODES.includes(view.view)) bad.push(`view must be one of ${VIEW_MODES.join(', ')}, not "${view.view}"`);
  if (view.speed != null && !(typeof view.speed === 'number' && Number.isFinite(view.speed) && view.speed >= 0)) bad.push(`speed must be a finite number >= 0, not "${view.speed}"`);
  if (bad.length) throw new Error(bad.join('\n'));
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// JSON inside <script>: neutralise "</script" and HTML comment openers.
const safeJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

/**
 * @param {object} o
 * @param {object} o.scenario  validated scenario
 * @param {string} [o.modelsFile]  models.json: { slot: "file.glb" | { src: "file.glb", ... } }
 * @param {string} [o.title]
 * @param {object} [o.view]
 * @param {boolean} [o.strict]  throw on model slots that are never drawn (else they are returned as warnings)
 * @returns {{ html: string, report: string[], warnings: string[] }}
 */
export function buildScenePage(o) {
  const issues = validateScenario(o.scenario);
  if (issues.length) throw new Error(issues.map((i) => `${i.path}: ${i.message}`).join('\n'));
  checkViewOptions(o.view);
  const report = [];
  const warnings = [];
  const files = {};
  let meshopt = false;
  let models;
  if (o.modelsFile) {
    const base = dirname(resolve(o.modelsFile));
    const raw = JSON.parse(readFileSync(o.modelsFile, 'utf8'));
    const embed = (src) => {
      if (src === null) return null;
      const path = resolve(base, src);
      // Keyed by path relative to models.json: two files with the same name in different folders stay apart.
      const name = relative(base, path).split(sep).join('/');
      if (!files[name]) {
        const buf = readFileSync(path);
        const r = inspectGltf(new Uint8Array(buf));
        if (r.extensionsUsed.includes('EXT_meshopt_compression')) meshopt = true;
        if (r.extensionsRequired.includes('KHR_draco_mesh_compression')) throw new Error(`${src}: Draco files need decoder files and can't be embedded offline; use meshopt (assets optimize)`);
        if (r.extensionsUsed.includes('KHR_texture_basisu')) throw new Error(`${src}: KTX2 textures need transcoder files and can't be embedded offline`);
        files[name] = buf.toString('base64');
        report.push(`model ${name}: ${Math.round(buf.length / 1024)} KiB, ${r.triangles.toLocaleString('en-US')} triangles`);
      }
      return name;
    };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${o.modelsFile}: must be a JSON object of slot: model`);
    // Slots that will never be drawn: typos, and node:<id> for nodes not in the scenario.
    const sim = new Simulation({ seed: o.scenario.seed, dt: o.scenario.dt, streams: o.scenario.streams });
    buildScenario(sim, o.scenario);
    const slotIssues = checkModelSlots(Object.keys(raw), [...sim.nodes].map((n) => n.id));
    if (slotIssues.length && o.strict) throw new Error(slotIssues.map((i) => `${o.modelsFile}: ${i.message}`).join('\n'));
    for (const i of slotIssues) warnings.push(`${o.modelsFile}: ${i.message}`);
    models = {};
    for (const [slot, given] of Object.entries(raw)) {
      const spec = typeof given === 'string' ? { src: given } : { ...given };
      spec.src = embed(spec.src);
      if (spec.lod) spec.lod = spec.lod.map((l) => ({ distance: l.distance, src: embed(l.src) }));
      models[slot] = spec;
    }
  }
  const data = { title: o.title ?? o.scenario.name ?? 'openflow3d scene', scenario: o.scenario, models, files, meshopt, view: o.view ?? {}, ...(o.lang ? { lang: o.lang } : {}), ...(o.strings ? { strings: o.strings } : {}) };
  const runtimePath = join(here, '../dist/standalone/scene.js');
  if (!existsSync(runtimePath)) throw new Error('dist/standalone/scene.js is missing: run npm run build');
  const runtime = readFileSync(runtimePath, 'utf8').replace(/<\/script/gi, '<\\/script') + legal(runtimePath);
  // Everything is inline; nothing may be fetched. WebAssembly only when meshopt models need it.
  const csp = [
    "default-src 'none'",
    `script-src 'unsafe-inline'${meshopt ? " 'wasm-unsafe-eval'" : ''}`,
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'connect-src data: blob:',
  ].join('; ');
  const html = pageShell({ title: data.title, csp, dark: !!o.view?.dark, runtime, sceneJson: safeJson(data), lang: o.lang });
  return { html, report, warnings };
}

/** The HTML around a runtime: styles, the #view element, optional embedded scene JSON. */
function pageShell({ title, csp, dark, runtime, sceneJson, lang = 'en' }) {
  const html = `<!DOCTYPE html>
<html lang="${esc(lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="generator" content="openflow3d build">
<title>${esc(title)}</title>
<style>
  :root { --ink: ${dark ? '#eef2f6' : '#11161c'}; --muted: ${dark ? '#9aa4b0' : '#5d6773'}; --panel: ${dark ? 'rgba(24,28,34,.94)' : 'rgba(255,255,255,.94)'}; --line: ${dark ? '#39404a' : '#d5dae0'}; }
  html, body { margin: 0; height: 100%; overflow: hidden; font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--ink); background: ${dark ? '#15181d' : '#eef1f4'}; }
  #view { position: absolute; inset: 0; }
  #bar, #kpis { position: absolute; background: var(--panel); border: 1px solid var(--line); border-radius: 10px; box-shadow: 0 2px 10px rgba(0,0,0,.08); }
  #bar { top: 12px; left: 12px; right: 12px; display: flex; flex-wrap: wrap; gap: 10px; align-items: center; padding: 8px 12px; }
  #bar input[type=range] { flex: 1 1 140px; min-width: 100px; }
  #clock { font-variant-numeric: tabular-nums; min-width: 64px; }
  .group { display: inline-flex; gap: 4px; align-items: center; }
  .label { color: var(--muted); margin-right: 2px; }
  button { font: inherit; color: var(--ink); background: transparent; border: 1px solid var(--line); border-radius: 6px; padding: 3px 9px; cursor: pointer; }
  button.on { background: var(--ink); color: ${dark ? '#15181d' : '#fff'}; border-color: var(--ink); }
  button:focus-visible, input:focus-visible, canvas:focus-visible { outline: 2px solid #ffb000; outline-offset: 1px; }
  canvas:focus-visible { outline-offset: -3px; }
  @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
  #kpis { top: 70px; right: 12px; display: grid; gap: 3px; padding: 10px 12px; min-width: 220px; }
  #kpis div { display: flex; justify-content: space-between; gap: 18px; }
  #kpis span { color: var(--muted); }
  #kpis b { font-variant-numeric: tabular-nums; }
  .of3d-heat-legend { bottom: 12px !important; }
  body.capture #bar, body.capture #kpis, body.capture .of3d-tooltip { display: none !important; }
  @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
</style>
</head>
<body>
<div id="view"></div>
${sceneJson ? `<script type="application/json" id="of3d-scene">${sceneJson}</script>\n` : ''}<script>${runtime}</script>
</body>
</html>
`;
  return html;
}

/**
 * The entry page of an OpenWOP frontend-plugin pack (surface "artifact-viewer"):
 * no scene inside; it reads the artifact from the host over ui-plugin/1.
 */
export function buildOpenwopViewer() {
  const runtimePath = join(here, '../dist/standalone/openwop-viewer.js');
  if (!existsSync(runtimePath)) throw new Error('dist/standalone/openwop-viewer.js is missing: run npm run build');
  const runtime = readFileSync(runtimePath, 'utf8').replace(/<\/script/gi, '<\\/script') + legal(runtimePath);
  // The host applies its own policy too; this one only narrows it.
  const csp = ["default-src 'none'", "script-src 'unsafe-inline' 'wasm-unsafe-eval'", "style-src 'unsafe-inline'", 'img-src data: blob:', 'connect-src data: blob:'].join('; ');
  return pageShell({ title: 'openflow3d viewer', csp, dark: false, runtime, sceneJson: null });
}

/**
 * The MCP Apps view (ui:// resource) for the MCP server's show_scenario tool:
 * no scene inside; it plays the scene from the tool result the host sends.
 */
export function buildMcpApp() {
  const runtimePath = join(here, '../dist/standalone/mcp-app.js');
  if (!existsSync(runtimePath)) throw new Error('dist/standalone/mcp-app.js is missing: run npm run build');
  const runtime = readFileSync(runtimePath, 'utf8').replace(/<\/script/gi, '<\\/script') + legal(runtimePath);
  const csp = ["default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", 'img-src data: blob:', 'connect-src data: blob:'].join('; ');
  return pageShell({ title: 'openflow3d', csp, dark: false, runtime, sceneJson: null });
}
