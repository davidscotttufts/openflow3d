#!/usr/bin/env node
// Look at a scenario: build its self-contained page with `openflow3d build`, then
// screenshot it with headless Chrome/Chromium (software WebGL, no GPU needed).
// An agent can read the PNG to check that the layout looks like the plant:
// stations beside their spurs, models upright and to scale, nothing floating.
//
//   node snapshot.mjs scenario.json -o shot.png [--models models.json] [--plan] [--size 1280x800] [--wait 8000]
//   CHROME=/path/to/chrome overrides the browser search.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const opt = { size: '1280x800', wait: '8000' };
const files = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '-o') opt.out = args[++i];
  else if (a === '--models') opt.models = args[++i];
  else if (a === '--size') opt.size = args[++i];
  else if (a === '--wait') opt.wait = args[++i];
  else if (a === '--plan') opt.plan = true;
  else files.push(a);
}
if (files.length !== 1 || !opt.out) {
  console.error('Usage: node snapshot.mjs <scenario.json> -o <shot.png> [--models models.json] [--plan] [--size 1280x800] [--wait ms]');
  process.exit(1);
}

// The openflow3d CLI: the repo's bin/ when run from a clone, else the installed package's.
function cli() {
  const here = dirname(fileURLToPath(import.meta.url));
  for (let d = here; ; d = dirname(d)) {
    const p = join(d, 'bin', 'openflow3d.mjs');
    if (existsSync(p) && existsSync(join(d, 'package.json'))) return p;
    if (dirname(d) === d) break;
  }
  for (let d = process.cwd(); ; d = dirname(d)) {
    const p = join(d, 'node_modules', 'openflow3d', 'bin', 'openflow3d.mjs');
    if (existsSync(p)) return p;
    if (dirname(d) === d) break;
  }
  return null;
}

function chrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const candidates = {
    darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
    win32: ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'],
  }[process.platform] ?? [];
  for (const c of candidates) if (existsSync(c)) return c;
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']) {
    const r = spawnSync('which', [name], { encoding: 'utf8' });
    if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return null;
}

const bin = cli();
if (!bin) {
  console.error('Cannot find the openflow3d CLI (bin/openflow3d.mjs): run from the openflow3d repo, or `npm i openflow3d@latest` in your project.');
  process.exit(1);
}
const browser = chrome();
if (!browser) {
  console.error('No Chrome, Chromium or Edge found. Install one, or set CHROME=/path/to/browser.');
  process.exit(1);
}

const html = join(mkdtempSync(join(tmpdir(), 'of3d-snap-')), 'scene.html');
const build = [bin, 'build', files[0], '-o', html, ...(opt.models ? ['--models', opt.models] : []), ...(opt.plan ? ['--plan'] : [])];
const b = spawnSync(process.execPath, build, { encoding: 'utf8' });
if (b.status !== 0) {
  console.error(b.stderr || b.stdout);
  process.exit(1);
}
const out = resolve(opt.out);
const [w, h] = opt.size.split('x');
const r = spawnSync(
  browser,
  ['--headless=new', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--hide-scrollbars', `--window-size=${w},${h}`, `--virtual-time-budget=${opt.wait}`, `--screenshot=${out}`, `${pathToFileURL(html).href}?capture`],
  { encoding: 'utf8', timeout: 120_000 },
);
if (!existsSync(out) || statSync(out).size === 0) {
  console.error(`The screenshot failed (exit ${r.status}).\n${r.stderr}`);
  process.exit(1);
}
console.log(`${out}: ${(statSync(out).size / 1024).toFixed(0)} KiB (page ${html})`);
