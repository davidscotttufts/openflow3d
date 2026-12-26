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
import { checkModelOptions, checkModelSlots, inspectGltf } from '../dist/assets/index.js';
import { Simulation, buildScenario, validateScenario } from '../dist/core/index.js';
// Stacker cranes, cube-grid storage and tugger trains (experimental): registers their node types.
import { EXTRA_TYPES } from '../dist/equipment-extra/index.js';
import { assertCinema, cinemaFiles, modelCredit } from '../dist/cinema/script.js';
import { buildOperations } from '../dist/operations/build.js';
import { validateOperations } from '../dist/operations/validate.js';
import { validateCameras } from '../dist/cameras/validate.js';
import { camerasForExport } from '../dist/cameras/share.js';
import { checkStrings, validLocale } from '../dist/three/strings.js';
import { overLinkBudget } from '../dist/standalone/budget.js';

const here = dirname(fileURLToPath(import.meta.url));

// The values FlowView accepts (kept equal to src/three's lists by a test).
export const LIGHTING_PRESETS = ['daylight', 'studio', 'warehouse', 'flat'];
export const HEAT_KINDS = ['congestion', 'utilisation'];
export const VIEW_MODES = ['orbit', 'plan', 'ride', 'walk'];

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
 * @param {object} [o.strings]  translated strings (text entries)
 * @param {string} [o.stringsFile]  where they came from, for messages
 * @param {string} [o.lang]  the page's language (a BCP 47 tag); KPI numbers follow it unless strings.locale is set
 * @param {object[]} [o.equipment]  OpenEBF records the scenario's `equipment` notes name, shown when a node is clicked
 * @param {object} [o.operations]  an operations file (openflow3d/operations): booked trucks, pick areas, shifts
 * @param {object} [o.cinema]  a cinema script (openflow3d/cinema): camera path, sky, trucks, cutaway
 * @param {string} [o.camerasFile]  where the cameras file came from, for messages
 * @param {string} [o.cinemaFile]  where the cinema script came from: its models, logo and pictures are found beside it
 * @param {string} [o.assets]  the folder they are in instead
 * @param {object} [o.proof]  a proof of the scenario (openflow3d prove), shown in the page as its evidence
 * @param {object} [o.cameras]  a cameras file (openflow3d/cameras); sensitive cameras are left out of the page
 * @param {boolean} [o.includeSensitiveCameras]  keep sensitive cameras (security cameras by default) in the page
 * @param {boolean} [o.strict]  throw on model slots that are never drawn (else they are returned as warnings)
 * @returns {{ html: string, report: string[], warnings: string[] }}
 */
/**
 * Why a Draco-compressed model can't go in a built page, and what to do. A page
 * fetches nothing, so it has no Draco decoder; refusing here keeps the model
 * from failing only once the page is opened.
 */
export const DRACO_PAGE =
  "the model is Draco-compressed (KHR_draco_mesh_compression), which a built page can't decode (it loads no decoder files). Recompress it with meshopt: openflow3d assets optimize <in.glb> <out.glb> (runs gltfpack), or gltfpack -cc";

export function buildScenePage(o) {
  const issues = validateScenario(o.scenario);
  if (issues.length) throw new Error(issues.map((i) => `${i.path}: ${i.message}`).join('\n'));
  if (o.operations !== undefined) {
    const wrong = validateOperations(o.operations, o.scenario);
    if (wrong.length) throw new Error(wrong.map((i) => `${i.path}: ${i.message}`).join('\n'));
  }
  let cameras;
  if (o.cameras !== undefined) {
    const wrong = validateCameras(o.cameras, o.scenario);
    if (wrong.length) {
      if (!o.camerasFile) throw new Error(wrong.map((i) => `cameras: ${i.path}: ${i.message}`).join('\n'));
      // The problems are in the cameras file, not the scenario: name it.
      const e = new Error(`${o.camerasFile}:\n${wrong.map((i) => `  ${i.path}: ${i.message}`).join('\n')}`);
      e.file = o.camerasFile;
      throw e;
    }
    if (o.includeSensitiveCameras !== undefined && typeof o.includeSensitiveCameras !== 'boolean') throw new Error(`includeSensitiveCameras must be true or false, got ${String(o.includeSensitiveCameras)}`);
    if (o.cinema || o.operations) throw new Error('cameras: a page with cameras cannot have a cinema script or an operations file yet; build them as separate pages');
    // Sensitive cameras never go into a page unless asked for.
    cameras = camerasForExport(o.cameras, { includeSensitive: o.includeSensitiveCameras === true, includeStreams: false });
  }
  checkViewOptions(o.view);
  const report = [];
  if (cameras) {
    const left = o.cameras.list.length - cameras.list.length;
    report.push(`cameras: ${cameras.list.length} in the page${left ? `, ${left} sensitive left out (include them with --include-sensitive-cameras)` : ''}`);
  }
  const warnings = [];
  // A page opens any scene, but one over a link's work budget may be slow to start or need much memory: say so.
  const heavy = overLinkBudget(o.scenario, 'from a link', o.operations);
  if (heavy) warnings.push(`${heavy.replace(/ Build it as .*$/, '')} The page opens it, but it may take a while to warm up and need a lot of memory.`);
  if (o.strings !== undefined || o.lang !== undefined) {
    const sf = o.stringsFile ?? 'strings';
    const bad = (msg) => {
      const e = new Error(`${sf}: ${msg}`);
      e.file = sf;
      throw e;
    };
    if (o.strings !== undefined && (o.strings === null || typeof o.strings !== 'object' || Array.isArray(o.strings)))
      bad(`must be a JSON object of "key": "text" (with an optional "lang"), got ${o.strings === null ? 'null' : Array.isArray(o.strings) ? 'a list' : typeof o.strings}`);
    if (o.lang !== undefined && !validLocale(o.lang))
      bad(`lang must be a language tag such as "de" or "pt-BR", got ${JSON.stringify(o.lang) ?? String(o.lang)}`);
  }
  if (o.strings !== undefined) {
    const sf = o.stringsFile ?? 'strings';
    const { unknown, wrong } = checkStrings(o.strings);
    if (wrong.length) {
      // Entries that format values are functions, which JSON can't carry.
      const hint = wrong.some((w) => w.includes('must be a function')) ? '\n(entries that format numbers or names are functions: set them in code, with FlowView strings)' : '';
      const e = new Error(`${sf}: ${wrong.join(`\n${sf}: `)}${hint}`);
      e.file = sf;
      throw e;
    }
    for (const u of unknown) warnings.push(`${sf}: ${u}`);
  }
  const files = {};
  let meshopt = false;
  let models;
  if (o.modelsFile) {
    const mf = o.modelsFile;
    // Errors here are about models.json (or a model file), not the scenario: say so.
    const fail = (msg) => {
      const e = new Error(`${mf}: ${msg}`);
      e.file = mf;
      throw e;
    };
    const base = dirname(resolve(mf));
    let text;
    try {
      text = readFileSync(mf, 'utf8');
    } catch (e) {
      fail(e.code === 'ENOENT' ? 'file not found' : e.message);
    }
    let raw;
    try {
      raw = JSON.parse(text);
    } catch (e) {
      fail(`not valid JSON (${e.message})`);
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('must be a JSON object of slot: model');
    // Each slot's options, before reading any model file.
    const problems = [];
    for (const [slot, given] of Object.entries(raw)) {
      if (typeof given === 'string') {
        if (!given) problems.push(`slot "${slot}": the model file name is empty`);
        continue;
      }
      // The file names are checked below, with this file's own wording.
      const bad = checkModelOptions(given).filter((m) => !/^(src|lod\[\d+\]\.src) must be a model/.test(m));
      if (given && typeof given === 'object' && !Array.isArray(given)) {
        if (typeof given.src !== 'string' || !given.src) bad.unshift(`src must be a model file name (relative to ${mf}), got ${JSON.stringify(given.src)}`);
        if (Array.isArray(given.lod))
          given.lod.forEach((l, i) => {
            if (l && typeof l === 'object' && l.src !== null && (typeof l.src !== 'string' || !l.src)) bad.push(`lod[${i}].src must be a model file name or null, got ${JSON.stringify(l.src)}`);
          });
        if (given.variants !== undefined) bad.push('variants are not supported in models.json (they need code to pick one); use loadModels');
        for (const k of ['variant', 'vary']) if (k in given) bad.push(`${k} is not supported in models.json (it is a function)`);
        if (given.animation && typeof given.animation === 'object' && 'drive' in given.animation) bad.push('animation.drive is not supported in models.json (it is a function)');
      }
      for (const b of bad) problems.push(`slot "${slot}": ${b}`);
    }
    if (problems.length) fail(problems.length === 1 ? problems[0] : `\n  ${problems.join('\n  ')}`);
    const embed = (slot, src) => {
      if (src === null) return null;
      // A URL is not a file: say so, rather than an ENOENT for a mangled path (a Windows drive letter is a path).
      if (/^[a-z][a-z0-9+.-]*:/i.test(src) && !/^[a-z]:[\\/]/i.test(src))
        fail(`slot "${slot}" (${src}): src is a URL; build embeds local files only (the page fetches nothing), so download the model and give its path`);
      const path = resolve(base, src);
      // Keyed by path relative to models.json: two files with the same name in different folders stay apart.
      const name = relative(base, path).split(sep).join('/');
      if (!files[name]) {
        const where = `slot "${slot}" (${src})`;
        let buf;
        try {
          buf = readFileSync(path);
        } catch (e) {
          fail(`${where}: ${e.code === 'ENOENT' ? `model file not found (looked for ${path})` : e.message}`);
        }
        let r;
        try {
          r = inspectGltf(new Uint8Array(buf));
        } catch (e) {
          fail(`${where}: ${e.message}`);
        }
        if (r.extensionsUsed.includes('EXT_meshopt_compression')) meshopt = true;
        if (r.extensionsRequired.includes('KHR_draco_mesh_compression')) fail(`${where}: ${DRACO_PAGE}`);
        if (r.extensionsUsed.includes('KHR_texture_basisu')) fail(`${where}: KTX2 textures need transcoder files and can't be embedded offline`);
        files[name] = buf.toString('base64');
        report.push(`model ${name}: ${Math.round(buf.length / 1024)} KiB, ${r.triangles.toLocaleString('en-US')} triangles`);
      }
      return name;
    };
    // Slots that will never be drawn: typos, and node:<id> for nodes not in the scenario.
    const sim = new Simulation({ seed: o.scenario.seed, dt: o.scenario.dt, streams: o.scenario.streams });
    if (o.operations) buildOperations(sim, o.scenario, o.operations);
    else buildScenario(sim, o.scenario);
    const slotIssues = checkModelSlots(Object.keys(raw), [...sim.nodes].map((n) => n.id));
    if (slotIssues.length && o.strict) fail(slotIssues.map((i) => i.message).join(`\n${mf}: `));
    for (const i of slotIssues) warnings.push(`${mf}: ${i.message}`);
    models = {};
    for (const [slot, given] of Object.entries(raw)) {
      const spec = typeof given === 'string' ? { src: given } : { ...given };
      spec.src = embed(slot, spec.src);
      if (spec.lod) spec.lod = spec.lod.map((l) => ({ distance: l.distance, src: embed(slot, l.src) }));
      models[slot] = spec;
    }
  }
  if (o.cinema) {
    assertCinema(o.cinema, { scenario: o.scenario });
    // Its models, logo and pictures go in the page too, under their own names.
    const at = o.cinemaFile ?? 'the cinema script';
    const base = resolve(o.assets ?? (o.cinemaFile ? dirname(resolve(o.cinemaFile)) : '.'));
    const credits = new Set();
    const bad = (key, msg) => {
      const e = new Error(`${at}: ${key}: ${msg}`);
      e.file = at;
      throw e;
    };
    const remote = [...Object.entries(o.cinema.models ?? {}).flatMap(([k, m]) => [typeof m === 'string' ? m : m.src].flat().map((f) => [`models.${k}`, f])), ['theme.logo', o.cinema.theme?.logo?.src], ...Object.entries(o.cinema.theme?.surfaces ?? {}).map(([k, v]) => [`theme.surfaces.${k}`, v.map])].find(([, f]) => /^https?:/i.test(f ?? ''));
    if (remote) bad(remote[0], `${remote[1]} is a URL; build embeds local files only (the page fetches nothing), so download it and give its name`);
    for (const { name, key } of cinemaFiles(o.cinema)) {
      let buf;
      try {
        buf = readFileSync(resolve(base, name));
      } catch (e) {
        bad(key, e.code === 'ENOENT' ? `${name} not found in ${base} (--assets gives another folder)` : e.message);
      }
      if (/\.(glb|gltf)$/i.test(name)) {
        let r;
        try {
          r = inspectGltf(new Uint8Array(buf));
        } catch (e) {
          bad(key, `${name}: ${e.message}`);
        }
        if (r.extensionsUsed.includes('EXT_meshopt_compression')) meshopt = true;
        if (r.extensionsRequired.includes('KHR_draco_mesh_compression')) bad(key, `${name}: ${DRACO_PAGE}`);
        if (r.extensionsUsed.includes('KHR_texture_basisu')) bad(key, `${name}: KTX2 textures need transcoder files and can't be embedded offline`);
        const c = modelCredit(new Uint8Array(buf).buffer);
        if (c) credits.add(`${name}: ${c}`);
      }
      files[`film:${name}`] = buf.toString('base64');
      report.push(`film ${key} ${name}: ${Math.round(buf.length / 1024)} KiB`);
    }
    if (credits.size) report.push(`credits shown in the page:\n    ${[...credits].join('\n    ')}`);
    if (o.cinema.speed !== undefined && o.view?.speed == null) o = { ...o, view: { ...o.view, speed: o.cinema.speed } };
  }
  // The page scripts have no room for aisles' front lanes (docs/equipment.md, "Front lanes at several heights").
  const lanes = o.scenario.nodes.filter((n) => n.type === 'aisle' && n.front !== undefined).map((n) => n.id);
  if (lanes.length) throw new Error(`${lanes.join(', ')}: an aisle with front lanes can't be shown in a built page yet (the page scripts have no room for them); run it with the CLI, or show it with openflow3d.js`);
  // Nor for shuttles that serve several levels (docs/equipment.md, "Shuttles that serve several levels"), which run in Node only.
  const banded = o.scenario.nodes.filter((n) => n.type === 'aisle' && ['levels', 'bands', 'change', 'changeTime', 'climbSpeed', 'climbAccel', 'perBand'].some((k) => n.shuttle?.[k] !== undefined)).map((n) => n.id);
  if (banded.length) throw new Error(`${banded.join(', ')}: an aisle whose shuttles serve several levels can't be shown in a built page (the standalone scripts have no room for them); run it with the CLI`);
  // Nor for racks more than two deep, placement, rehandleTo or shuttle.deepTime (docs/equipment.md, "Racks more than one load deep").
  const deep = o.scenario.nodes.filter((n) => n.type === 'aisle' && (n.depth > 2 || n.placement !== undefined || n.rehandleTo !== undefined || n.shuttle?.deepTime !== undefined)).map((n) => n.id);
  if (deep.length) throw new Error(`${deep.join(', ')}: an aisle with racks more than two deep, placement, rehandleTo or shuttle.deepTime can't be shown in a built page (the standalone scripts have no room for them); run it with the CLI`);
  const data = { title: o.title ?? o.cinema?.title ?? o.scenario.name ?? 'openflow3d scene', scenario: o.scenario, models, files, meshopt, view: o.view ?? {}, ...(o.lang ? { lang: o.lang } : {}), ...(o.strings ? { strings: o.strings } : {}), ...(o.proof ? { proof: o.proof } : {}), ...(o.cinema ? { cinema: o.cinema } : {}), ...(o.operations ? { operations: o.operations } : {}), ...(o.equipment?.length ? { equipment: o.equipment } : {}), ...(cameras?.list.length ? { cameras } : {}) };
  // A page with an operations file takes the runtime that runs both (with the evidence panel and the equipment card too), and the one with
  // the film if it has a cinema script.
  // A page with a cinema script takes the cinema runtime (which has the evidence panel too); one with a proof
  // or equipment records takes the runtime with the evidence panel and the equipment card.
  // A page with cameras takes the runtime with the evidence panel and the cameras.
  let runtimeFile = data.operations ? (data.cinema ? 'scene-operations-cinema.js' : 'scene-operations.js') : data.cinema ? 'scene-cinema.js' : data.cameras ? 'scene-cameras.js' : data.proof || data.equipment ? 'scene-evidence.js' : 'scene.js';
  // Stacker cranes, cube-grid storage and tugger trains (openflow3d/equipment-extra) are drawn by scene-extra.js only,
  // which has the evidence panel and the equipment card too (a proof, equipment records).
  const extra = [...new Set(o.scenario.nodes.filter((n) => EXTRA_TYPES.includes(n.type)).map((n) => n.type))];
  // With cameras, a film or an operations file too, scene-extra-site.js, which has all of those as well.
  if (extra.length) runtimeFile = runtimeFile === 'scene.js' || runtimeFile === 'scene-evidence.js' ? 'scene-extra.js' : 'scene-extra-site.js';
  const runtimePath = join(here, `../dist/standalone/${runtimeFile}`);
  if (!existsSync(runtimePath)) throw new Error(`dist/standalone/${runtimeFile} is missing: run npm run build`);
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
function pageShell({ title, csp, dark, runtime, sceneJson, lang = 'en', extra = '' }) {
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
  #proof { position: absolute; left: 12px; bottom: 12px; max-width: min(460px, calc(100vw - 24px)); background: var(--panel); border: 1px solid var(--line); border-radius: 10px; box-shadow: 0 2px 10px rgba(0,0,0,.08); }
  #proof summary { cursor: pointer; padding: 8px 12px; font-weight: 600; }
  #proof .body { padding: 0 12px 10px; max-height: 46vh; overflow: auto; }
  #proof ul { margin: 6px 0; padding: 0; list-style: none; }
  #proof li { margin: 3px 0; }
  #proof .muted, #proof code { color: var(--muted); }
  #proof code { display: block; margin-top: 6px; font-size: 12px; word-break: break-all; }
  #equip { position: absolute; right: 12px; bottom: 12px; max-width: min(360px, calc(100vw - 24px)); max-height: 46vh; overflow: auto; padding: 8px 12px; background: var(--panel); border: 1px solid var(--line); border-radius: 10px; box-shadow: 0 2px 10px rgba(0,0,0,.08); }
  #equip ul { margin: 6px 0; padding-left: 16px; }
  #equip .muted { color: var(--muted); }
  #credits { position: absolute; right: 12px; bottom: 12px; max-width: min(420px, calc(100vw - 24px)); max-height: 40vh; overflow: auto; padding: 6px 12px; font-size: 12px; background: var(--panel); border: 1px solid var(--line); border-radius: 10px; }
  #credits summary { cursor: pointer; }
  #credits p { margin: 6px 0; color: var(--muted); }
  body.capture #proof, body.capture #equip, body.capture #credits { display: none !important; }
  .of3d-heat-legend { bottom: 12px !important; }
  body.capture #bar, body.capture #kpis, body.capture .of3d-tooltip { display: none !important; }
  @media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
</style>
</head>
<body>
<main id="view"></main>
${sceneJson ? `<script type="application/json" id="of3d-scene">${sceneJson}</script>\n` : ''}${extra}<script>${runtime}</script>
</body>
</html>
`;
  return html;
}

/**
 * A page that holds a signed bundle (openflow3d/bundle) instead of a scenario:
 * its runtime is the lock screen (bundle-page.js), which checks the signature
 * against `trust`, asks the viewer for the key or passphrase in a form, and
 * only then starts the scene runtime the page carries as text. The bundle
 * must have been verified against `trust` already (`info` is what that gave).
 * Models are not embedded: they are drawn as plain shapes.
 * @returns {{ html: string }}
 */
export function buildBundlePage({ bundle, info, trust, title, view = {}, lang, strings }) {
  checkViewOptions(view);
  if (lang !== undefined && !validLocale(lang)) throw new Error(`lang must be a language tag such as "de" or "pt-BR", got ${JSON.stringify(lang)}`);
  if (strings !== undefined) {
    const { wrong } = checkStrings(strings);
    if (wrong.length) throw new Error(wrong.join('\n'));
  }
  if (!info.meta.files.some((f) => f.kind === 'scenario')) throw new Error('the bundle holds no scenario file; a page needs one');
  // The file kinds are in the signed metadata, readable without the key: they choose the runtime.
  const runtimeFile = info.meta.files.some((f) => f.kind === 'operations') ? 'scene-operations.js' : 'scene.js';
  const read = (file) => {
    const p = join(here, `../dist/standalone/${file}`);
    if (!existsSync(p)) throw new Error(`dist/standalone/${file} is missing: run npm run build`);
    return readFileSync(p, 'utf8').replace(/<\/script/gi, '<\\/script') + legal(p);
  };
  const runtime = read(runtimeFile);
  const lock = read('bundle-page.js');
  const page = { trust, view, ...(title !== undefined ? { title } : {}), ...(lang ? { lang } : {}), ...(strings ? { strings } : {}) };
  // Same policy as every built page: nothing is fetched, nothing is sent.
  const csp = ["default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", 'img-src data: blob:', 'connect-src data: blob:'].join('; ');
  const extra =
    `<script type="application/json" id="of3d-bundle">${safeJson(bundle)}</script>\n` +
    `<script type="application/json" id="of3d-bundle-page">${safeJson(page)}</script>\n` +
    `<script type="text/plain" id="of3d-runtime">${runtime}</script>\n`;
  return { html: pageShell({ title: title ?? info.meta.title, csp, dark: !!view.dark, runtime: lock, sceneJson: null, lang, extra }) };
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
 * The hosted viewer page (site/view.html): no scene inside; it plays the
 * scenario carried in its link's fragment (src/standalone/link.ts), which the
 * MCP server's show_scenario returns. Same policy as built pages: no network.
 */
export function buildViewerPage() {
  const runtimePath = join(here, '../dist/standalone/view.js');
  if (!existsSync(runtimePath)) throw new Error('dist/standalone/view.js is missing: run npm run build');
  const runtime = readFileSync(runtimePath, 'utf8').replace(/<\/script/gi, '<\\/script') + legal(runtimePath);
  const csp = ["default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", 'img-src data: blob:', 'connect-src data: blob:'].join('; ');
  return pageShell({ title: 'openflow3d scenario', csp, dark: false, runtime, sceneJson: null });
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
