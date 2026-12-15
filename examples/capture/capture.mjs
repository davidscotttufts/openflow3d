// Render a scene page to video, frame by frame, with Playwright and ffmpeg.
//
//   npx openflow3d build examples/scenarios/goods-to-person.json -o scene.html
//   npm install playwright && npx playwright install chromium   (once)
//   node examples/capture/capture.mjs scene.html out.mp4 --from 0 --to 120 --fps 30 --speed 10
//
// --edit: follow the cut in the page's cinema script (its `edit`): each clip at its own speed, nothing between.
// --speed: simulated seconds per video second. Every frame is drawn by
// window.render(t), so the video is the same on any machine, however slow.
// The page is opened with ?capture (controls hidden), and every request
// other than the page itself is blocked.
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const FLAGS = ['--edit', '--gpu', '--no-captions']; // take no value
const [page, out = 'out.mp4'] = args.filter((a, i) => !a.startsWith('--') && (!args[i - 1]?.startsWith('--') || FLAGS.includes(args[i - 1])));
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? Number(args[i + 1]) : d;
};
if (!page) {
  console.error('usage: node capture.mjs <scene.html> [out.mp4] [--from s] [--to s] [--fps n] [--speed n | --edit] [--width px] [--height px] [--cam x,y,z,tx,ty,tz] [--channel chrome] [--gpu]');
  process.exit(1);
}
const fps = opt('fps', 30);
const speed = opt('speed', 10);
const from = opt('from', 0);
const width = opt('width', 1280);
const height = opt('height', 720);

let playwright;
try {
  playwright = await import('playwright');
} catch {
  console.error('This example needs Playwright: npm install playwright && npx playwright install chromium');
  process.exit(1);
}
// Use Playwright's Chromium, or an installed Chrome: --channel chrome, or CHROME_PATH=/path/to/chrome.
const ci = args.indexOf('--channel');
const browser = await playwright.chromium.launch({
  channel: ci >= 0 ? args[ci + 1] : undefined,
  executablePath: process.env.CHROME_PATH || undefined,
  // --gpu: hardware WebGL (about 8× faster: 0.14 s vs 1.16 s per 1080p frame on an
  // Apple-silicon Mac). Without it, SwiftShader renders on the CPU and works anywhere.
  args: args.includes('--gpu')
    ? ['--enable-gpu', '--ignore-gpu-blocklist', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])]
    : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
const tab = await ctx.newPage();
const url = `${pathToFileURL(resolve(page)).href}?capture`;
// Offline: only the page itself may load.
await tab.route('**/*', (route) => (route.request().url().startsWith(url.split('?')[0]) || route.request().url().startsWith('data:') ? route.continue() : route.abort()));
tab.on('pageerror', (e) => console.error('page error:', e.message));
await tab.goto(url);
await tab.waitForFunction(() => typeof window.render === 'function');
await tab.evaluate(() => window.renderReady);
// --cam x,y,z,tx,ty,tz: camera position and the point it looks at (metres).
const camArg = args[args.indexOf('--cam') + 1];
if (args.includes('--cam')) {
  const [x, y, z, tx, ty, tz] = camArg.split(',').map(Number);
  await tab.evaluate(([x, y, z, tx, ty, tz]) => window.view.setCamera({ x, y, z }, { x: tx, y: ty, z: tz }), [x, y, z, tx, ty, tz]);
}
const to = opt('to', await tab.evaluate(() => window.duration ?? 60));
const cut = args.includes('--edit') ? await tab.evaluate(() => window.filmEdit?.duration ?? null) : null;
if (args.includes('--edit') && !cut) throw new Error('--edit: the page has no cinema script with an `edit`');
const frames = Math.max(1, Math.round((cut ?? (to - from) / speed) * fps));
// With --edit, the simulation time of every frame, asked for once.
const times = cut ? await tab.evaluate(([n, r]) => Array.from({ length: n }, (_, f) => window.filmEdit.simTime(f / r)), [frames, fps]) : null;

const ffmpeg = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(fps), '-i', '-', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '20', out], {
  stdio: ['pipe', 'inherit', 'inherit'],
});
const done = new Promise((res, rej) => ffmpeg.on('close', (c) => (c === 0 ? res() : rej(new Error(`ffmpeg exited with ${c}`)))));
// The whole view, so a film's captions are in the picture (--no-captions: the canvas alone).
const shot = tab.locator(args.includes('--no-captions') || !cut ? 'canvas' : '#view').first();
const t0 = Date.now();
for (let f = 0; f < frames; f++) {
  const t = times ? times[f] : from + (f / fps) * speed;
  await tab.evaluate((time) => window.render(time), t);
  const png = await shot.screenshot({ type: 'png' });
  if (!ffmpeg.stdin.write(png)) await new Promise((r) => ffmpeg.stdin.once('drain', r));
  if (f % fps === 0) process.stdout.write(`\rframe ${f + 1}/${frames}  sim ${t.toFixed(0)} s`);
}
ffmpeg.stdin.end();
await done;
await browser.close();
console.log(`\n${out}: ${frames} frames (${(frames / fps).toFixed(1)} s of video, ${cut ? 'the cut' : `sim ${from}–${to} s`}) in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
