// Builds the documentation site into site/docs/ (Markdown → HTML) and the
// examples gallery into site/gallery.html. Run `npm run demo` too, for the
// example pages the gallery links to.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'site/docs');
mkdirSync(out, { recursive: true });
if (existsSync(join(root, 'docs/media'))) cpSync(join(root, 'docs/media'), join(out, 'media'), { recursive: true });
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const REPO = 'https://github.com/davidscotttufts/openflow3d';

// Pages, in menu order: [source, output, menu title]; a fourth item 'lesson' lists the page
// under the training course, shown in the menu only on the course's own pages.
const pages = [
  ['README.md', 'index.html', 'Overview'],
  ['docs/why-openflow3d.md', 'why-openflow3d.html', 'Why openflow3d'],
  ['docs/tutorial.md', 'tutorial.html', 'Tutorial: 5 minutes'],
  ['docs/course/README.md', 'course.html', 'Training course'],
  ['docs/course/01-first-scenario.md', 'course-01-first-scenario.html', 'Lesson 1: A first scenario', 'lesson'],
  ['docs/course/02-validate-and-check.md', 'course-02-validate-and-check.html', 'Lesson 2: Validation and checks', 'lesson'],
  ['docs/course/03-seeds-and-replications.md', 'course-03-seeds-and-replications.html', 'Lesson 3: Seeds and replications', 'lesson'],
  ['docs/course/04-comparing-designs.md', 'course-04-comparing-designs.html', 'Lesson 4: Comparing designs', 'lesson'],
  ['docs/course/05-sizing.md', 'course-05-sizing.html', 'Lesson 5: Sizing a line', 'lesson'],
  ['docs/course/06-proofs.md', 'course-06-proofs.html', 'Lesson 6: Proofs', 'lesson'],
  ['docs/course/07-3d-view.md', 'course-07-3d-view.html', 'Lesson 7: The 3D view', 'lesson'],
  ['docs/course/08-operations.md', 'course-08-operations.html', 'Lesson 8: Operations', 'lesson'],
  ['docs/course/09-live-data.md', 'course-09-live-data.html', 'Lesson 9: Live data', 'lesson'],
  ['docs/course/10-assistant-tools.md', 'course-10-assistant-tools.html', 'Lesson 10: The assistant tools', 'lesson'],
  ['docs/course/quiz.md', 'course-quiz.html', 'Certification quiz'],
  ['docs/from-simpy.md', 'from-simpy.html', 'Coming from SimPy'],
  ['docs/equipment.md', 'equipment.html', 'Equipment'],
  ['docs/equipment-records.md', 'equipment-records.html', 'Equipment records'],
  ['docs/interop.md', 'interop.html', 'Equipment records as AAS and NGSI-LD'],
  ['docs/sizing.md', 'sizing.html', 'Sizing a line'],
  ['docs/capacity.md', 'capacity.html', 'Capacity sweeps'],
  ['docs/distributions.md', 'distributions.html', 'Distributions'],
  ['docs/statistics.md', 'statistics.html', 'Statistics and replications'],
  ['docs/proof.md', 'proof.html', 'Proofs'],
  ['docs/gantt.md', 'gantt.html', 'Resource states (Gantt)'],
  ['docs/sankey.md', 'sankey.html', 'Where loads went (Sankey)'],
  ['docs/policies.md', 'policies.html', 'Decision policies'],
  ['docs/agents.md', 'agents.html', 'Agents and outside deciders'],
  ['docs/learning.md', 'learning.html', 'Learning agents'],
  ['docs/optimisation.md', 'optimisation.html', 'Optimisation'],
  ['docs/data.md', 'data.html', 'Live data and calibration'],
  ['docs/real-data.md', 'real-data.html', 'Fitting real data'],
  ['docs/synth.md', 'synth.html', 'Synthetic camera data'],
  ['docs/cinema.md', 'cinema.html', 'Cinema: films of a simulation'],
  ['docs/photoreal.md', 'photoreal.html', 'Photoreal stills and films (path tracing)'],
  ['docs/operations.md', 'operations.html', 'Operations: trucks, yards, picking and shipping'],
  ['docs/stock-scan.md', 'stock-scan.html', 'Stock scans against the book'],
  ['docs/delivery.md', 'delivery.html', 'Delivery routes and rehandles'],
  ['docs/energy.md', 'energy.html', 'Energy and CO₂'],
  ['docs/system-dynamics.md', 'system-dynamics.html', 'System dynamics'],
  ['docs/tracks.md', 'tracks.html', 'Tracks: what really happened'],
  ['docs/areas.md', 'areas.html', 'Areas with live figures'],
  ['docs/building.md', 'building.html', 'Building systems and rules'],
  ['docs/layers.md', 'layers.html', 'Layers, see-through, measuring and the site on the map'],
  ['docs/timeline.md', 'timeline.html', 'Timelines: keyframed values on tracks'],
  ['docs/plan.md', 'plan.html', 'A 2D plan of a running plant'],
  ['docs/kinematics.md', 'kinematics.html', 'Robot arms: kinematics and move times'],
  ['docs/equipment-extra.md', 'equipment-extra.html', 'Stacker cranes, cube-grid storage and tugger trains'],
  ['docs/twin.md', 'twin.html', 'The twin artifact: schema and validator for OpenWOP hosts'],
  ['docs/network.md', 'network.html', 'Capacity curves for network planning'],
  ['docs/defaults.md', 'defaults.html', 'Default figures and their sources'],
  ['docs/ai.md', 'ai.html', 'AI assistants (MCP)'],
  ['docs/assistant.md', 'assistant.html', 'Assistant panel'],
  ['docs/agents-harness.md', 'agents-harness.html', 'Coding agents'],
  ['docs/assets.md', 'assets.html', '3D models'],
  ['docs/embedding.md', 'embedding.html', 'Embedding and video'],
  ['docs/motion.md', 'motion.html', 'Believable load motion (visual only)'],
  ['docs/share.md', 'share.html', 'Watching together (shared viewing)'],
  ['docs/bundles.md', 'bundles.html', 'Signed and encrypted model bundles'],
  ['docs/splat.md', 'splat.html', 'Splat backdrop of the real building'],
  ['docs/react.md', 'react.html', 'React and react-three-fiber'],
  ['docs/import.md', 'import.html', 'Importing a layout'],
  ['docs/ifc.md', 'ifc.html', 'Building import from IFC'],
  ['docs/editor.md', 'editor.html', 'Layout editor'],
  ['docs/fit.md', 'fit.html', 'Fit tools: measuring a 3D model against a layout'],
  ['docs/compose.md', 'compose.html', 'Composing scenarios from fragments, and merging edits'],
  ['docs/project.md', 'project.html', 'Project manifests: one file that names a project\'s files'],
  ['docs/library.md', 'library.html', 'Bricks and libraries: parts that click into place'],
  ['docs/rig.md', 'rig.html', 'Rigs: which parts of a model move, and what drives them'],
  ['docs/studio.md', 'studio.html', 'Studio and batch runs (containers)'],
  ['docs/cookbook/README.md', 'cookbook.html', 'Scenario cookbook'],
  ['docs/live.md', 'live.html', 'Live data (VDA 5050, MQTT)'],
  ['docs/live-conveyor.md', 'live-conveyor.html', 'Live conveyor and PLC states'],
  ['docs/live-bridges.md', 'live-bridges.html', 'Live bridges: Modbus TCP and OPC UA'],
  ['docs/live-site.md', 'live-site.html', 'A live site: warehouse event feeds'],
  ['docs/fleet-control.md', 'fleet-control.html', 'Fleet write-back (VDA 5050 orders)'],
  ['docs/emulate.md', 'emulate.html', 'Plant emulation for virtual commissioning'],
  ['docs/cosim.md', 'cosim.html', 'Co-simulation and physics checks'],
  ['docs/usd-webgpu.md', 'usd-webgpu.html', 'OpenUSD and WebGPU'],
  ['docs/xr.md', 'xr.html', 'VR and AR walkthroughs'],
  ['docs/cameras.md', 'cameras.html', 'Cameras: camera views and coverage'],
  ['docs/validation.md', 'validation.html', 'Validation'],
  ['docs/performance.md', 'performance.html', 'Performance'],
  ['docs/accessibility.md', 'accessibility.html', 'Accessibility and translation'],
  ['docs/api.md', 'api.html', 'API and versioning'],
  ['ROADMAP.md', 'roadmap.html', 'Roadmap'],
  ['CHANGELOG.md', 'changelog.html', 'Changelog'],
  ['CONTRIBUTING.md', 'contributing.html', 'Contributing'],
  ['docs/support.md', 'support.html', 'Support'],
  ['SECURITY.md', 'security.html', 'Security and verifying releases'],
  ['docs/threat-model.md', 'threat-model.html', 'Threat model'],
];
const known = new Map(pages.map(([src, html]) => [src, html]));
for (const f of readdirSync(join(root, 'docs'))) if (f.endsWith('.md') && !known.has(`docs/${f}`)) console.warn(`docs/${f} is not in the docs site menu`);
for (const f of readdirSync(join(root, 'docs/course'))) if (f.endsWith('.md') && !known.has(`docs/course/${f}`)) console.warn(`docs/course/${f} is not in the docs site menu`);

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const slug = (s) => s.toLowerCase().replace(/<[^>]+>/g, '').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-');

function render(src) {
  const here = dirname(src);
  const toc = [];
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth }) {
        const text = this.parser.parseInline(tokens);
        const id = slug(text);
        if (depth === 2) toc.push([id, text.replace(/<[^>]+>/g, '')]);
        return `<h${depth} id="${id}"><a class="anchor" href="#${id}" aria-hidden="true">#</a>${text}</h${depth}>\n`;
      },
      image({ href, title, text }) {
        // Images under docs/media are copied to site/docs/media; anything else comes from GitHub.
        let url = href;
        if (!/^[a-z]+:/.test(href)) {
          const target = join(here, href).replace(/^\.\//, '');
          url = target.startsWith('docs/media/') ? target.slice('docs/'.length) : `${REPO}/raw/main/${target}`;
        }
        return `<img src="${esc(url)}" alt="${esc(text)}"${title ? ` title="${esc(title)}"` : ''}>`;
      },
      link({ href, title, tokens }) {
        const text = this.parser.parseInline(tokens);
        let url = href;
        if (!/^[a-z]+:|^#/.test(href)) {
          const [path, hash] = href.split('#');
          const target = join(here, path).replace(/^\.\//, '');
          if (known.has(target)) url = known.get(target) + (hash ? `#${hash}` : '');
          else url = `${REPO}/blob/main/${target}${hash ? `#${hash}` : ''}`;
        }
        return `<a href="${esc(url)}"${title ? ` title="${esc(title)}"` : ''}>${text}</a>`;
      },
    },
  });
  const html = marked.parse(readFileSync(join(root, src), 'utf8'));
  return { html, toc };
}

const css = `
:root { --ink:#141a21; --muted:#5b6672; --line:#dde2e8; --soft:#f4f6f8; --accent:#2f6fd6; color-scheme: light dark; }
@media (prefers-color-scheme: dark) { :root { --ink:#e8edf2; --muted:#9aa5b1; --line:#2c333c; --soft:#1a1f26; --accent:#7aa7f0; } body { background:#12161b; } }
* { box-sizing: border-box; }
body { margin:0; font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif; color:var(--ink); }
a { color:var(--accent); }
.skip { position:absolute; left:-999px; } .skip:focus { left:12px; top:12px; background:var(--soft); padding:6px 10px; z-index:9; }
header { display:flex; align-items:center; gap:18px; padding:12px 24px; border-bottom:1px solid var(--line); }
header .brand { font-weight:700; color:var(--ink); text-decoration:none; }
header .ver { color:var(--muted); font-size:13px; }
header nav { margin-left:auto; display:flex; gap:16px; font-size:14px; }
.wrap { display:grid; grid-template-columns: 240px minmax(0, 1fr); max-width:1180px; margin:0 auto; }
aside { padding:24px 16px; border-right:1px solid var(--line); font-size:14px; position:sticky; top:0; align-self:start; max-height:100vh; overflow:auto; }
aside ul { list-style:none; padding:0; margin:0 0 18px; } aside li { margin:2px 0; }
aside a { color:var(--ink); text-decoration:none; display:block; padding:3px 8px; border-radius:6px; }
aside a[aria-current] { background:var(--soft); font-weight:600; }
aside .toc a { color:var(--muted); padding-left:16px; font-size:13px; }
main { padding:28px 40px 80px; min-width:0; }
h1 { font-size:32px; line-height:1.2; margin-top:0; } h2 { margin-top:2em; padding-top:.4em; border-top:1px solid var(--line); } h1,h2,h3 { position:relative; }
.anchor { position:absolute; left:-1em; opacity:0; text-decoration:none; color:var(--muted); } h1:hover .anchor,h2:hover .anchor,h3:hover .anchor { opacity:1; }
code { font:0.88em ui-monospace,SFMono-Regular,Menlo,monospace; background:var(--soft); padding:.1em .3em; border-radius:4px; }
pre { background:var(--soft); padding:14px 16px; border-radius:8px; overflow:auto; border:1px solid var(--line); } pre code { background:none; padding:0; }
table { border-collapse:collapse; display:block; overflow:auto; } th,td { border:1px solid var(--line); padding:6px 10px; text-align:left; vertical-align:top; } th { background:var(--soft); }
img { max-width:100%; }
:focus-visible { outline:2px solid #ffb000; outline-offset:2px; }
@media (max-width: 800px) { .wrap { grid-template-columns: 1fr; } aside { position:static; max-height:none; border-right:0; border-bottom:1px solid var(--line); } main { padding:20px; } }
.cards { display:grid; grid-template-columns:repeat(auto-fill, minmax(260px, 1fr)); gap:16px; margin-top:20px; }
.card { border:1px solid var(--line); border-radius:10px; padding:16px 18px; display:flex; flex-direction:column; gap:6px; }
.card h2, .card h3 { margin:0; padding:0; border:0; font-size:18px; } .card p { margin:0; color:var(--muted); font-size:14px; flex:1; }
.card.featured { grid-column:1 / -1; border:2px solid var(--accent); background:var(--soft); } .card.featured h3 { font-size:21px; }
.card .tags { font-size:12px; color:var(--muted); } .card a.open { font-weight:600; }
`;

function shell({ title, body, current, toc = [], base = '' }) {
  const inCourse = pages.some(([src, html]) => html === current && src.startsWith('docs/course/'));
  const menu = pages
    .filter(([, , , kind]) => kind !== 'lesson' || inCourse)
    .map(([, html, name, kind]) => `<li${kind === 'lesson' ? ' class="toc"' : ''}><a href="${base}${html}"${html === current ? ' aria-current="page"' : ''}>${esc(name)}</a></li>`)
    .join('');
  const tocHtml = toc.length ? `<ul class="toc" aria-label="On this page">${toc.map(([id, t]) => `<li><a href="#${id}">${esc(t)}</a></li>`).join('')}</ul>` : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · openflow3d</title>
<style>${css}</style>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header><a class="brand" href="${base}index.html">openflow3d</a><span class="ver">v${esc(pkg.version)}</span>
<nav aria-label="Site"><a href="${base}../gallery.html">Examples</a><a href="${base}../index.html">Live demo</a><a href="${REPO}">GitHub</a></nav></header>
<div class="wrap">
<aside><nav aria-label="Documentation"><ul>${menu}</ul></nav>${tocHtml}</aside>
<main id="main">${body}</main>
</div>
</body>
</html>
`;
}

for (const [src, html, name] of pages) {
  const { html: page, toc } = render(src);
  const body = src === 'docs/course/quiz.md' ? page.replace('<!-- quiz -->', quizHtml()) : page;
  writeFileSync(join(out, html), shell({ title: name, body, current: html, toc }));
  console.log(`site/docs/${html}`);
}

// Examples gallery. Each card: [href, title, text, tags]; a fifth item 'docs' makes it a card that links to a docs page (no live page).
// The highlights come first, most striking first; the first is shown wide.
const highlights = [
  ['index.html', 'Fulfilment centre', 'The flagship: 8 shuttle aisles, 10 pick stations on one loop, a sorter, forklifts and trucks, over 6,000 loads live, in a building with a mezzanine. Break an aisle and it turns red (setNodeTint) while its work goes elsewhere; show the bottlenecks or a heat map, take a guided tour, or run a capacity sweep in Web Workers.', 'Scenario JSON · workers · capacity sweep · setNodeTint'],
  ['photoreal.html', 'Photoreal stills and a short film', 'Path-traced stills of the live view, and a two-second film, rendered in your browser (the path tracer is bundled into the page). Needs WebGL 2 and a capable graphics card; a still takes seconds to minutes.', 'openflow3d/photoreal · experimental'],
  ['weather.html', 'Rain by day, lamps at night', 'The distribution centre in the open under the film sky: rain falling dark against daylight and pale at night, cloud, any hour, and pole lamps round the plant that light it from dusk to dawn. Six moments to jump to, or set the hour, rain and cloud yourself.', 'openflow3d/cinema · sky.lamps · experimental'],
  ['cameras.html', 'Camera views and coverage', 'An invented site with security, tracking, inspection and vehicle cameras. Click a camera to see what it sees, show every camera in a grid, and tint the floor with what they cover, blind spots behind the racks included. One camera has a stand-in live video (the twin re-rendered): switch between Simulation, Live, Blend and Split, check the error, and line it up.', 'openflow3d/cameras · experimental'],
  ['storage.html', 'Storage aisles in depth', 'One invented shuttle aisle built seven ways: front lanes at three heights, a shuttle for every two levels, climbing shuttles, racks three loads deep, buffers beside the rack with telescopic arms, two lifts that work both ways, and a lift that carries two totes with the feeds at the lift. Live lines an hour and what limits the aisle beside the 3D view, and an hour of two-way lifts against one in, one out.', 'Storage aisle · liftRoles · liftLoads · feedX · aisle.limits()'],
  ['equipment-extra.html', 'Stacker cranes, cube storage and tugger trains', 'Three kinds of equipment from openflow3d/equipment-extra running live: a stacker crane storing and retrieving pallets in one aisle, robots digging for bins on a cube grid, and a tugger train on a milk run, each with its figures beside the textbook formula it is checked against (Bozer–White cycle times, dig depth, round time).', 'openflow3d/equipment-extra · experimental'],
  ['film.html', 'The film: from the yard to the trailer', 'A 102-second film of one simulation: a truck docks, the building opens, orders are picked, palletized and wrapped, and a forklift loads the trailer.', 'Video · openflow3d/cinema'],
  ['floor.html', 'What really happened on the floor', 'Half an hour of an invented warehouse as a location system reports it: 8 pickers and 4 forklifts drawn as paths (a spaghetti diagram) and a time grid over a chosen window, replayed (with follow), with areas and the time in each, dock doors watched by a building rule with the energy each alert wasted, a layer bar and a measuring tool.', 'openflow3d/tracks · /areas · /building · /layers · experimental'],
];
const sections = [
  ['Viewing and films', [
    ['cinema.html', 'The same film, live', 'The distribution centre of the film running in your browser: play, seek, jump to a shot, ask “what if”, or take the camera yourself.', 'openflow3d/cinema · experimental'],
    ['goods-to-person.html', 'Goods-to-person', 'Storage aisle with shuttles and lifts, a loop conveyor and pick stations. Click a tote to follow it; try the ride view.', 'FlowView · React-free'],
    ['distribution-centre.html', 'Distribution centre', 'Inbound trucks, depalletizing, a tilt-tray sorter, palletizers, a forklift fleet and outbound trucks: one offline page.', 'Scenario JSON · openflow3d build'],
    ['scene.html', 'Failures and heat map', 'The goods-to-person scenario with shuttle and lift failures, sample 3D models and the utilisation heat map.', 'Models · failures · heat'],
    ['xr.html', 'VR and AR walkthrough', 'Stand in a goods-to-person site in a VR headset: teleport, snap turn, point at totes and machines, ride along; or put it on a real table in AR. Says plainly when the browser has no WebXR.', 'openflow3d/xr · experimental'],
    ['splat.html', 'Splat backdrop of the building', 'A Gaussian-splat “capture” of a hall behind the goods-to-person layout, lined up from picked points with each point’s error shown. The hall is invented and made in the page; the splat renderer is bundled in. Needs WebGL 2.', 'openflow3d/splat · experimental'],
    ['kinematics.html', 'Robot arm kinematics', 'An invented six-axis arm moving totes between two conveyors: inverse kinematics at each point, joint moves timed by the slowest joint, trapezoid or S-curve profiles, and the trajectory as CSV.', 'openflow3d/kinematics · experimental'],
    ['plan2d.html', 'A 2D plan of a running plant', 'Two minutes of an invented plant recorded in the page, then drawn at any moment on a plain 2D canvas as a pure function of the time, with no WebGL: loads, machine states and a busy-share heat map, said in words for screen readers. For film renderers and slide tools.', 'openflow3d/plan · experimental'],
    ['docs/timeline.html', 'Timelines: keyframed values on tracks', 'A small file format for animation behind a timeline panel: tracks of keys and clips, each giving its value at any time, in any order. Your code applies the values; it has no page of its own.', 'openflow3d/timeline · experimental', 'docs'],
    ['synth.html', 'Synthetic camera data', 'Frames of the goods-to-person site with randomised lights, materials, camera and distractor boxes, each as its picture, its semantic classes and its depth: training data for vision models.', 'openflow3d/synth'],
    ['stress.html?loops=200&per=100', 'Stress test: 20,000 loads', '200 conveyor loops with 100 loads each, with the profiling overlay. Static equipment is batched.', 'Performance'],
    ['stress-worker.html', 'Stress test in a Web Worker', 'The same kind of load with the simulation in a worker and only positions sent to the page, so drawing never waits for the model.', 'openflow3d/worker · Performance'],
  ]],
  ['Storage and lifts', [
    ['lifts.html', 'Lifts that share traffic, and loads with routes', 'Two lifts with no group, then sharing traffic by shortest queue or in turn, with an hour of each rule compared; the same lift cell placed twice in a composed site, each bringing its own group; two pick stations on a through lane; and order totes with two stops.', 'liftGroups · route · passThrough · openflow3d/compose'],
    ['rig.html', 'A rig driven by the simulation', 'A shuttle aisle’s signals (lift height, a shuttle’s place, its telescopic arms’ reach) read live with simulationSignals, and a rig file that poses a desk model made in the page from them, with which figures are estimates.', 'openflow3d/rig · experimental'],
  ]],
  ['Operations', [
    ['operations.html', 'Operations screens', 'Three invented sites: a door board and truck lists that follow the 3D view, plan against actual, a shift handover page to print, order progress by wave, and a staffing chart whose bars you drag to see what a change of hours would do.', 'openflow3d/operations · operations/react · experimental'],
    ['delay.html', 'A truck running late, side by side', 'The same day twice, as it is and with one truck 45 minutes late, in two linked 3D views with a door board each, and what moves: departures, waiting work and orders that slip. Can look for a fix.', 'openflow3d/operations · experimental'],
    ['delivery.html', 'A multi-stop delivery: rehandles, stacking, axle loads and the round', 'An invented truck of 504 cases for six stops, unloaded stop by stop in 3D: cases for later stops that have to come off and go back, then the same with the plan improved. With invented stacking rules, a rigid truck and a round: stacking findings, the load on each axle after every stop, arrival times against time windows, and the cheapest stop order.', 'openflow3d/delivery · experimental'],
    ['stock-scan.html', 'A stock scan against the book', 'An invented scanning-robot export over the goods-to-person rack: each place coloured by how scan and book compare, in 3D and on a scan view, and a what-if run from the scanned stock.', 'openflow3d/operations · experimental'],
    ['sankey.html', 'Where loads went (Sankey diagram)', 'One hour of the distribution centre as a Sankey diagram from its load histories: by piece of equipment, kind of equipment or zone, for one kind of load or from a later minute, with small flows put together.', 'openflow3d/data · openflow3d/react'],
  ]],
  ['Live data and plant control', [
    ['live-conveyor.html', 'Live conveyor and PLC states', 'Five minutes of recorded PLC data from an invented parcel hub, played into the model: a jam, a station fault, photo-eyes, scans and diverter decisions. Mirror the plant, or run beside it and watch the drift alarms.', 'openflow3d/live · experimental'],
    ['live-site.html', 'A site kept up by an event feed', 'Four hours of invented yard, warehouse and labour events replayed into a live site: the door board and truck lists as the feed tells it, with the trucks’ forecast run again every half hour.', 'openflow3d/operations · experimental'],
    ['fleet-control.html', 'Fleet write-back (VDA 5050)', 'The distribution centre\'s forklift decisions sent as VDA 5050 orders to two simulated vehicles in the page, whose state comes back into the view. Dry run or live to the simulated vehicles; stop everything, or press a vehicle\'s emergency stop and watch the watchdog hold it.', 'openflow3d/fleet-control · experimental'],
    ['docs/emulate.html', 'Plant emulation for virtual commissioning', 'The simulation plays the plant for a PLC or soft PLC over Modbus TCP or OPC UA PubSub, in lockstep, with injected faults and test cases that pass or fail. It opens a network port, so it runs in Node, not in a page.', 'openflow3d/emulate · experimental · Node', 'docs'],
    ['docs/cosim.html', 'Co-simulation and physics checks', 'Step the simulation in lockstep with other tools (FMI-style participants, a Python tank model in the example) and check transfers with a physics model. Runs in Node.', 'openflow3d/cosim · experimental · Node', 'docs'],
  ]],
  ['Data and planning', [
    ['energy.html', 'Energy and CO₂', 'Half an hour of the distribution centre metered: kWh, peak power, Wh per case and kg CO₂, each as a band from the low to the high published figures; the forklifts as generic vehicles, battery forklifts or small robots; and a Gantt chart of their states.', 'openflow3d/energy · experimental'],
    ['network.html', 'Capacity curve for network planning', 'A site’s capacity at each volume and headcount, drawn from its facility capacity file (JSON or CSV, ready for a network-planning tool), or a small one made in the page; then a week’s staffing from a demand forecast.', 'openflow3d/network · experimental'],
    ['system-dynamics.html', 'A long-range trend driving the floor', 'A stock-and-flow model of growing demand and delayed hiring sets a packing hall’s arrival rate and headcount every simulated hour, and reads back what was shipped, for two to eight weeks.', 'openflow3d/sd · experimental'],
    ['fitting.html', 'Fitting distributions to an event log', 'An invented event log read as CSV, cut into gaps and process times and fitted with every family (gamma, Weibull, lognormal, Erlang and more), ranked by AIC, with the warnings for too few samples and for gaps that are mostly 0.', 'openflow3d/data'],
  ]],
  ['Building and importing', [
    ['editor.html', 'Layout editor', 'Place equipment from a palette, draw and join conveyor tracks on a grid, set properties with live checks, export the scenario JSON, and run it in the same view. Zoom, fit and a 3D look while editing; play, speed, restart and plan, 3D or walk views while running.', 'openflow3d/editor · experimental'],
    ['import.html', 'From a CAD drawing and a hall model to a running layout', 'An invented conveyor plan as ASCII DXF and an invented hall as OpenUSD, both made and read in the page: the drawing’s layers and what each is taken as (change one and it is imported again), the hall’s walls, columns and racks as obstacles and a backdrop, a check of the plan against the hall, and the layout running in 3D.', 'dxfToLayout · openflow3d/usd/import · openflow3d/ifc'],
    ['compose.html', 'A site from fragments, and merged edits', 'Three fragment files joined by their ports into one scenario that runs in 3D; then two people’s edits merged field by field, the one conflict shown with both values, and either side kept. Download 30 s of it as animated USDZ.', 'openflow3d/compose · experimental'],
    ['bricks.html', 'A line from a library of bricks', 'The example library of nine invented conveyor bricks, read in the page: add a brick and it clicks onto the free out port of the last one, put a second infeed onto a merge’s side port, undo, and watch the composed line run. Says where each brick’s figures come from.', 'openflow3d/library · experimental'],
    ['docs/fit.html', 'Fit a 3D model to the layout', 'Measure a plant’s model against its simulated layout: the height a load rests at, the middle between side guides, a few heights a track should follow, and a gap report with a suggested change for each difference, as data. Works on your own model, in Node or a page.', 'openflow3d/fit · experimental', 'docs'],
    ['docs/usd-webgpu.html', 'OpenUSD export and import', 'A scenario and its run written as one OpenUSD stage with time samples, for USD viewers and 3D tools, from the command line, in Node or in a page; and an OpenUSD layout read back as a plan, nodes and backdrop. Try it live: the “site from fragments” example has an export button.', 'openflow3d/usd · openflow3d/usd/import', 'docs'],
    ['docs/ifc.html', 'Building import from IFC', 'A building’s walls, columns, doors, spaces and racks read from an IFC file, as a plan to lay out against and a 3D backdrop. Needs the optional web-ifc package; the example runs in Node.', 'openflow3d/ifc · experimental · Node', 'docs'],
  ]],
  ['Sharing and integration', [
    ['docs/twin.html', 'The twin artifact for a host app', 'The payload a host stores for its 3D viewer, with its JSON Schema and a validator that lists every problem with a path, for a host’s backend; and a view mounted inside a host app that gives everything back when it goes.', 'openflow3d/twin · experimental', 'docs'],
    ['docs/project.html', 'Project manifests', 'One project.json that names a scenario and the files beside it (a cinema script, an operations file, cameras, models), each by path and kind, with checks that the files are there and read.', 'openflow3d/project · experimental', 'docs'],
    ['bundle.html', 'Signed, encrypted model bundle', 'The page makes a key pair in your browser, signs and encrypts a model into one file, and opens copies of it: as sent, with one character changed, with the title changed, signed by another key, and with the wrong key. Only the first opens.', 'openflow3d/bundle · experimental'],
    ['share.html', 'Watching together', 'Two viewers of one simulation in one page, sharing time, camera and presenter over a BroadcastChannel; open the page in another tab to join. Across machines it needs a relay server of your own (see the docs).', 'openflow3d/share · experimental'],
    ['assistant.html', 'Assistant panel', 'An assistant beside the 3D view that answers questions and runs what-ifs with the library’s tools. Here it talks to a pretend model in the page, with no network and no key; a real model needs a proxy you run, which holds the key.', 'openflow3d/assistant · experimental'],
    ['react.html', 'React UI kit', '<OpenFlowView> with the control bar, KPI panel, load inspector and scenario sliders.', 'openflow3d/react'],
    ['r3f.html', 'react-three-fiber', 'The simulation as a component inside an r3f <Canvas>.', 'openflow3d/r3f'],
    ['embed.html', 'Embedding', 'A host page controlling a scene in a sandboxed iframe through the of3d:1 protocol.', 'openflow3d/embed'],
    ['openwop-host.html', 'OpenWOP plugin viewer', 'A mock host driving the ui-plugin/1 viewer made by build --target openwop-plugin.', 'Integration'],
  ]],
  ['Learning', [
    ['docs/course.html', 'Training course and quiz', 'Ten short lessons from a first scenario through validation, seeds and replications, comparing designs, sizing, proofs, the 3D view, operations and live data to the assistant tools, each with code that runs and an exercise; then a 22-question quiz marked in the page.', 'Docs · course', 'docs'],
  ]],
];
const card = ([href, title, text, tags, kind], extra = '') =>
  `<article class="card${extra}"><h3>${esc(title)}</h3><p>${esc(text)}</p><div class="tags">${esc(tags)}</div><a class="open" href="${esc(href)}">${kind === 'docs' ? 'Read the docs' : 'Open example'}<span class="skip"> ${esc(title)}</span> →</a></article>`;
const count = sections.reduce((n, [, cards]) => n + cards.length, highlights.length);
const toc = sections.map(([name]) => [name.toLowerCase().replace(/[^a-z]+/g, '-'), name]);
const gallery = shell({
  title: 'Examples',
  current: '',
  base: 'docs/',
  toc: [['highlights', 'Highlights'], ...toc],
  body: `<h1>Examples</h1><p>${count} examples. Every live example runs in the browser with no server and no network; the few marked Node link to their docs instead. Sources are in <a href="${REPO}/tree/main/examples">examples/</a>. With a 3D view focused, press S for a spoken summary, or see the <a href="docs/accessibility.html">keyboard controls</a>.</p>
<h2 id="highlights">Highlights</h2><div class="cards">${highlights.map((c, i) => card(c, i === 0 ? ' featured' : '')).join('\n')}</div>
${sections.map(([name, cards], i) => `<h2 id="${toc[i][0]}">${esc(name)}</h2><div class="cards">${cards.map((c) => card(c)).join('\n')}</div>`).join('\n')}`,
}).replace(`href="docs/../gallery.html"`, `href="gallery.html" aria-current="page"`).replace(/href="docs\/\.\.\//g, 'href="');
writeFileSync(join(root, 'site/gallery.html'), gallery);
console.log('site/gallery.html');

// The demo film (docs/media/film.mp4), with the credits its CC BY models ask for (NOTICE).
const by = (name, who, url) => `<li><a href="${url}">${esc(name)}</a> by ${esc(who)}</li>`;
const film = shell({
  title: 'The film: from the yard to the trailer',
  current: '',
  base: 'docs/',
  // On a phone the film comes first, not the docs menu.
  body: `<style>@media (max-width: 800px) { aside { order: 1; } }</style><h1>From the yard to the trailer</h1><p>One simulated distribution centre, filmed with <a href="docs/cinema.html">openflow3d/cinema</a>. The simulation moves the loads, stations and vehicles. A JSON script adds the camera, the building and the scenery.</p>
<video controls playsinline preload="metadata" poster="docs/media/film-poster.jpg" width="1920" height="1080" style="width:100%;height:auto;border-radius:10px;background:#000" aria-describedby="film-text"><source src="docs/media/film.mp4" type="video/mp4"><a href="docs/media/film.mp4">Download the film (MP4)</a></video>
<p id="film-text">102 seconds, no sound. A truck turns into the yard and reverses onto a dock. The roof lifts off to show the racks, the picking line and the docks. Forklifts bring pallets out of the racks, people pick at numbered stations, a robot builds each pallet, and a machine wraps it. Automated vehicles take the pallets to the dock, a forklift loads the trailer, and the truck leaves.</p>
<p><a href="cinema.html"><strong>Open it live</strong></a> to take the camera or change the operation, or <a href="docs/cinema.html">make your own film</a> from a scenario and a JSON script.</p>
<h2 id="credits">Model credits</h2><p>These models are used under <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>, with changes listed in <a href="${REPO}/blob/main/NOTICE">NOTICE</a>:</p><ul>${[
    by('Semi Truck Baked', '3DE_Study', 'https://sketchfab.com/3d-models/semi-truck-baked-3e8c5275aeab487fa37d227ce0bd1a9a'),
    by('Truck Trailer', 'cmitche1', 'https://sketchfab.com/3d-models/truck-trailer-cd9a5677626f4b648a4a3b1e0d9ca5b9'),
    by('Forklift', 'Ethian74', 'https://sketchfab.com/3d-models/forklift-d40cae50e04145dd997cdca415cd72ad'),
    by('Pallet_Standard', 'Open Robotics (Cole Biesemeyer)', 'https://fuel.gazebosim.org/1.0/OpenRobotics/models/Pallet_Standard'),
  ].join('')}</ul>`,
}).replace(/href="docs\/\.\.\//g, 'href="');
writeFileSync(join(root, 'site/film.html'), film);
console.log('site/film.html');
void basename;

// The certification quiz (docs/course/quiz.json), rendered into its page: questions, a button that
// marks the answers in the page, and each answer with its reason to reveal. Nothing leaves the page.
function quizHtml() {
  const quiz = JSON.parse(readFileSync(join(root, 'docs/course/quiz.json'), 'utf8'));
  const inline = new Marked({ gfm: true });
  const md = (s) => inline.parseInline(s);
  const lessonHtml = (f) => known.get(`docs/course/${f}`);
  const items = quiz.questions.map((q, i) => {
    const name = `q-${q.id}`;
    const input =
      q.type === 'choice'
        ? q.options.map((o, j) => `<label class="opt"><input type="radio" name="${name}" value="${j}"> ${md(o)}</label>`).join('')
        : `<label class="opt">Your figure: <input type="number" step="any" name="${name}" inputmode="decimal"></label>`;
    const right = q.type === 'choice' ? md(q.options[q.answer]) : `${q.answer}${q.tolerance ? ` (± ${q.tolerance})` : ''}`;
    const lesson = pages.find(([src]) => src === `docs/course/${q.lesson}`);
    return `<fieldset class="q" id="${esc(name)}"><legend><span class="n">${i + 1}.</span> ${md(q.text)}</legend>${input}<p class="mark" aria-live="polite"></p><details><summary>Answer</summary><p><strong>${right}</strong>. ${md(q.why)} See <a href="${lessonHtml(q.lesson)}">${esc(lesson ? lesson[2] : q.lesson)}</a>.</p></details></fieldset>`;
  });
  const key = quiz.questions.map((q) => ({ id: q.id, type: q.type, answer: q.answer, tolerance: q.tolerance ?? 0 }));
  return `<style>
.q { border:1px solid var(--line); border-radius:10px; padding:12px 16px; margin:14px 0; } .q legend { font-weight:600; padding:0 6px; }
.q .opt { display:block; margin:4px 0; } .q .mark { margin:6px 0 0; font-weight:600; } .q .mark:empty { display:none; }
.q.right { border-color:#2e8b57; } .q.wrong { border-color:#c0392b; } #quiz-score { font-size:18px; font-weight:600; }
</style>
<div id="quiz">${items.join('\n')}
<p><button type="button" id="quiz-check">Check my answers</button> <button type="button" id="quiz-reset">Start again</button></p>
<p id="quiz-score" aria-live="polite"></p></div>
<script>
(() => {
  const key = ${JSON.stringify(key)};
  const pass = ${Number(quiz.pass)};
  const box = (q) => document.getElementById('q-' + q.id);
  document.getElementById('quiz-check').addEventListener('click', () => {
    let right = 0;
    for (const q of key) {
      const el = box(q);
      let ok = false;
      if (q.type === 'choice') { const c = el.querySelector('input:checked'); ok = !!c && Number(c.value) === q.answer; }
      else { const v = el.querySelector('input').value.trim(); ok = v !== '' && Math.abs(Number(v) - q.answer) <= q.tolerance; }
      if (ok) right++;
      el.classList.toggle('right', ok); el.classList.toggle('wrong', !ok);
      el.querySelector('.mark').textContent = ok ? 'Right.' : 'Not this one: open the answer.';
    }
    document.getElementById('quiz-score').textContent = right + ' of ' + key.length + ' right. ' + (right >= pass ? 'A pass (' + pass + ' needed).' : pass + ' are needed to pass: go back over the lessons of the ones you missed.');
  });
  document.getElementById('quiz-reset').addEventListener('click', () => {
    for (const q of key) { const el = box(q); el.classList.remove('right', 'wrong'); el.querySelector('.mark').textContent = ''; for (const i of el.querySelectorAll('input')) { if (i.type === 'radio') i.checked = false; else i.value = ''; } el.querySelector('details').open = false; }
    document.getElementById('quiz-score').textContent = '';
  });
})();
</script>`;
}
