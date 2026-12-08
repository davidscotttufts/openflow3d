#!/usr/bin/env node
// openflow3d command line: validate, run and compare scenario files.
import { spawnSync } from 'node:child_process';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import {
  KpiRecorder,
  Simulation,
  assertScenario,
  buildScenario,
  compareScenarios,
  dxfToLayout,
  layoutToScenario,
  historyCSV,
  scenarioJsonSchema,
  summary,
  validateScenario,
  VERSION,
} from '../dist/core/index.js';
import { formatReport, inspectGltf } from '../dist/assets/index.js';
import { HEAT_KINDS, LIGHTING_PRESETS, buildOpenwopViewer, buildScenePage } from './build-scene.mjs';

const HELP = `openflow3d ${VERSION}

Usage:
  openflow3d validate <scenario.json>...
  openflow3d run <scenario.json> [--duration s] [--seed n] [--every s] [--csv kpis.csv] [--history loads.csv] [--json]
  openflow3d compare <a.json> <b.json>... [--duration s] [--seed n]
  openflow3d schema            print the scenario JSON Schema
  openflow3d build <scenario.json> -o <scene.html> [--models models.json] [--title text] [--strings strings.json]
                   [--lighting daylight|studio|warehouse|flat] [--heat congestion|utilisation]
                   [--speed n] [--plan] [--dark] [--bottlenecks] [--budget KiB]
                               one self-contained HTML file: no network, window.render(t) for video
  openflow3d build --target openwop-plugin -o entry.html
                               viewer page for an OpenWOP frontend-plugin pack (reads canvas.twin3d artifacts)
  openflow3d import <plan.dxf|layout.json> -o <scenario.json> [--scale m-per-unit] [--process s] [--rate per-hour]
                   [--conveyor-layer regex] [--station-layer regex]
                               a runnable scenario from a CAD plan (conveyor centre lines, station blocks)
  openflow3d assets inspect <model.glb>... [--json]
  openflow3d assets optimize <in.glb> <out.glb> [--simplify 0.5] [--ktx2] [--keep-names]
                               (runs gltfpack, which you install separately)

Times are in simulated seconds. Without --duration, a scenario's own "duration" is used (else 3600).`;

const args = process.argv.slice(2);
const cmd = args.shift();
const flags = {};
const BOOL = new Set(['json', 'ktx2', 'keep-names', 'plan', 'dark', 'bottlenecks']);
const files = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '-o') flags.out = args[++i];
  else if (a.startsWith('--')) {
    const key = a.slice(2);
    if (BOOL.has(key)) flags[key] = true;
    else if (key === 'o') flags.out = args[++i];
    else flags[key] = args[++i];
  } else files.push(a);
}
const KNOWN = new Set([...BOOL, 'out', 'duration', 'seed', 'every', 'csv', 'history', 'models', 'title', 'strings', 'lighting', 'heat', 'speed', 'budget', 'target', 'scale', 'process', 'rate', 'conveyor-layer', 'station-layer', 'simplify']);
for (const k of Object.keys(flags)) {
  if (!KNOWN.has(k)) fail(`unknown option --${k} (see openflow3d --help)`);
  if (!BOOL.has(k) && flags[k] === undefined) fail(`--${k} needs a value`);
}
const num = (k) => {
  if (flags[k] === undefined) return undefined;
  const v = Number(flags[k]);
  if (!Number.isFinite(v) || (k === 'seed' && !Number.isInteger(v)) || (k !== 'seed' && v < 0)) fail(`--${k} must be ${k === 'seed' ? 'an integer' : 'a non-negative number'}, not "${flags[k]}"`);
  return v;
};
const regex = (k) => {
  if (!flags[k]) return undefined;
  try {
    return new RegExp(flags[k], 'i');
  } catch (e) {
    fail(`--${k}: not a valid regular expression (${e.message})`);
  }
};

function read(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    fail(`${file}: ${e.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    fail(`${file}: not valid JSON (${e.message})`);
  }
}

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function fmt(v) {
  if (!Number.isFinite(v)) return '—';
  return Math.abs(v) < 10 && v % 1 !== 0 ? v.toFixed(2) : Math.round(v).toLocaleString('en-US');
}

switch (cmd) {
  case 'import': {
    if (files.length !== 1 || !flags.out) fail(HELP);
    const f = files[0];
    let layout;
    if (/\.dxf$/i.test(f)) {
      let text;
      try {
        text = readFileSync(f, 'utf8');
      } catch (e) {
        fail(`${f}: ${e.message}`);
      }
      if (/^AC10\d\d/.test(text.slice(0, 6))) fail(`${f}: a binary DXF; save it as ASCII DXF and try again`);
      layout = dxfToLayout(text, {
        scale: num('scale'),
        conveyorLayer: regex('conveyor-layer'),
        stationLayer: regex('station-layer'),
      });
    } else layout = read(f);
    if (!layout.conveyors?.length && !layout.stations?.length) fail(`${f}: no conveyors or stations found (check the layer names: --conveyor-layer, --station-layer)`);
    const spec = layoutToScenario(layout, { name: basename(f).replace(/\.[^.]+$/, ''), processTime: num('process'), rate: num('rate') });
    const issues = validateScenario(spec);
    writeFileSync(flags.out, `${JSON.stringify(spec, null, 2)}\n`);
    const count = (t) => spec.nodes.filter((n) => n.type === t).length;
    console.log(`${flags.out}: ${count('track')} conveyors, ${count('station')} stations, ${count('source')} sources${issues.length ? ` (${issues.length} problems: run validate)` : ''}`);
    console.log('Next: set rates, times and destinations, then `openflow3d build` it.');
    break;
  }
  case 'validate': {
    if (!files.length) fail(HELP);
    let bad = 0;
    for (const f of files) {
      const issues = validateScenario(read(f));
      if (!issues.length) console.log(`✓ ${f}`);
      else {
        bad++;
        console.log(`✗ ${f}`);
        for (const i of issues) console.log(`  ${i.path}: ${i.message}`);
      }
    }
    process.exit(bad ? 1 : 0);
    break;
  }
  case 'run': {
    if (files.length !== 1) fail(HELP);
    const spec = read(files[0]);
    const issues = validateScenario(spec);
    if (issues.length) fail(issues.map((i) => `${i.path}: ${i.message}`).join('\n'));
    const sim = new Simulation({ seed: num('seed') ?? spec.seed, dt: spec.dt, recordHistory: !!flags.history });
    const built = buildScenario(sim, spec);
    const rec = flags.csv ? new KpiRecorder(sim, built.kpis, num('every') ?? 60) : null;
    const duration = num('duration') ?? spec.duration ?? 3600;
    const t0 = performance.now();
    sim.run(duration);
    const ms = performance.now() - t0;
    const kpis = Object.fromEntries(built.kpis.map((k) => [k.name, k.value(sim)]));
    if (rec) writeFileSync(flags.csv, rec.toCSV());
    if (flags.history) writeFileSync(flags.history, historyCSV(sim));
    if (flags.json) console.log(JSON.stringify({ scenario: spec.name ?? basename(files[0]), kpis, ...summary(sim) }, null, 2));
    else {
      console.log(`${spec.name ?? basename(files[0])}: ${duration} s simulated in ${(ms / 1000).toFixed(2)} s (seed ${sim.seed})`);
      const w = Math.max(...Object.keys(kpis).map((k) => k.length), 4);
      for (const [k, v] of Object.entries(kpis)) console.log(`  ${k.padEnd(w)}  ${fmt(v)}`);
      if (flags.csv) console.log(`KPIs every ${num('every') ?? 60} s → ${flags.csv}`);
      if (flags.history) console.log(`Load history → ${flags.history}`);
    }
    break;
  }
  case 'compare': {
    if (files.length < 2) fail(HELP);
    const variants = files.map((f) => {
      const s = read(f);
      try {
        assertScenario(s);
      } catch (e) {
        fail(`${f}:\n${e.message}`);
      }
      return { name: s.name ?? basename(f, '.json'), scenario: s };
    });
    const cmp = compareScenarios(variants, { duration: num('duration'), seed: num('seed') });
    if (flags.json) console.log(JSON.stringify({ kpis: cmp.kpis, runs: cmp.runs }, null, 2));
    else console.log(cmp.table());
    break;
  }
  case 'assets': {
    const sub = files.shift();
    if (sub === 'inspect') {
      if (!files.length) fail(HELP);
      for (const f of files) {
        let report;
        try {
          report = inspectGltf(readFileSync(f));
        } catch (e) {
          fail(`${f}: ${e.message}`);
        }
        if (flags.json) console.log(JSON.stringify({ file: f, ...report }, null, 2));
        else console.log(`${f}\n${formatReport(report)
          .split('\n')
          .map((l) => `  ${l}`)
          .join('\n')}`);
      }
    } else if (sub === 'optimize') {
      if (files.length !== 2) fail(HELP);
      const [input, output] = files;
      // meshopt geometry compression (-cc), quantised attributes; optional simplify and KTX2 textures.
      const args = ['-i', input, '-o', output, '-cc'];
      if (flags.simplify !== undefined) args.push('-si', String(num('simplify')));
      if (flags.ktx2) args.push('-tc');
      if (flags['keep-names']) args.push('-kn', '-km');
      const found = spawnSync('gltfpack', ['-h'], { stdio: 'ignore' });
      if (found.error) {
        console.error('gltfpack is not installed. Install it (npm install -g gltfpack, or a release from');
        console.error('https://github.com/zeux/meshoptimizer/releases), then run again. The command is:');
        console.error(`  gltfpack ${args.join(' ')}`);
        process.exit(1);
      }
      const r = spawnSync('gltfpack', args, { stdio: 'inherit' });
      if (r.status !== 0) process.exit(r.status ?? 1);
      const a = statSync(input).size;
      const b = statSync(output).size;
      console.log(`${input} ${Math.round(a / 1024)} KB → ${output} ${Math.round(b / 1024)} KB (${Math.round((1 - b / a) * 100)}% smaller)`);
      console.log('Load it with loadModels(): the meshopt decoder is built in.');
    } else fail(HELP);
    break;
  }
  case 'build': {
    if (flags.target === 'openwop-plugin') {
      if (!flags.out) fail(HELP);
      const html = buildOpenwopViewer();
      writeFileSync(flags.out, html);
      console.log(`${flags.out}: ${(Buffer.byteLength(html) / 1024).toFixed(0)} KiB: OpenWOP frontend-plugin entry (surface artifact-viewer, hostApi artifact.read)`);
      break;
    }
    if (files.length !== 1 || !flags.out) fail(HELP);
    if (flags.lighting !== undefined && !LIGHTING_PRESETS.includes(flags.lighting)) fail(`--lighting must be one of ${LIGHTING_PRESETS.join(', ')}, not "${flags.lighting}"`);
    if (flags.heat !== undefined && !HEAT_KINDS.includes(flags.heat)) fail(`--heat must be one of ${HEAT_KINDS.join(', ')}, not "${flags.heat}"`);
    const scenario = read(files[0]);
    let page;
    try {
      page = buildScenePage({
        scenario,
        modelsFile: flags.models,
        title: flags.title,
        ...(flags.strings ? (() => {
          const { lang, ...strings } = read(flags.strings);
          return { lang, strings };
        })() : {}),
        view: {
          lighting: flags.lighting,
          heat: flags.heat ?? null,
          speed: num('speed'),
          view: flags.plan ? 'plan' : 'orbit',
          dark: !!flags.dark,
          bottlenecks: !!flags.bottlenecks,
        },
      });
    } catch (e) {
      fail(`${files[0]}:\n${e.message}`);
    }
    writeFileSync(flags.out, page.html);
    const kib = Buffer.byteLength(page.html) / 1024;
    const budget = num('budget') ?? 2048;
    for (const r of page.report) console.log(`  ${r}`);
    console.log(`${flags.out}: ${kib.toFixed(0)} KiB (budget ${budget} KiB)${kib > budget ? '  OVER BUDGET' : ''}`);
    console.log('Open it in a browser, or capture it frame by frame with window.render(t) (add ?capture to hide the controls).');
    if (kib > budget) process.exit(1);
    break;
  }
  case 'schema':
    console.log(JSON.stringify(scenarioJsonSchema, null, 2));
    break;
  default:
    console.log(HELP);
    process.exit(cmd && cmd !== 'help' && cmd !== '--help' ? 1 : 0);
}
