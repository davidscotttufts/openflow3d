// Render a path-traced film from Node, frame by frame, with Playwright: the
// page does the path tracing (WebGL 2) and sends each PNG here, which writes
// it to a folder. Then ffmpeg makes the video.
//
//   npm run demo                         (builds site/photoreal.html)
//   npm install playwright && npx playwright install chromium   (once)
//   node examples/capture/photoreal-frames.mjs site/photoreal.html frames --start 300 --frames 48 --fps 24 --samples 128 --gpu
//   ffmpeg -framerate 24 -i frames/frame-%05d.png -c:v libx264 -pix_fmt yuv420p -crf 18 film.mp4
//
// The page must set window.photorealFilm(options, sinkName), as
// examples/browser/photoreal.ts does. Frame k is drawn at simulation time
// start + k × speed / fps through the page's deterministic seek, so the frames
// are the same on any machine, however slow (to within the path tracer's
// noise: see docs/photoreal.md). --gpu uses the machine's GPU; without it
// Chromium renders WebGL on the CPU (SwiftShader), which works anywhere but is
// very slow for path tracing: keep --samples and the size small then.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const FLAGS = ['--gpu', '--no-denoise'];
const [page, dir = 'frames'] = args.filter((a, i) => !a.startsWith('--') && (!args[i - 1]?.startsWith('--') || FLAGS.includes(args[i - 1])));
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? Number(args[i + 1]) : d;
};
if (!page) {
  console.error('usage: node photoreal-frames.mjs <page.html> [frames-dir] [--start s] [--frames n] [--fps n] [--speed n] [--samples n] [--width px] [--height px] [--seed n] [--gpu] [--no-denoise]');
  process.exit(1);
}
const fps = opt('fps', 24);
// The image keeps the page's view shape unless both --width and --height are given.
const width = opt('width', 1280);
const height = opt('height', undefined);

let playwright;
try {
  playwright = await import('playwright');
} catch {
  console.error('This example needs Playwright: npm install playwright && npx playwright install chromium');
  process.exit(1);
}
const browser = await playwright.chromium.launch({
  args: args.includes('--gpu')
    ? ['--enable-gpu', '--ignore-gpu-blocklist', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])]
    : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
});
const tab = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 })).newPage();
const url = pathToFileURL(resolve(page)).href;
// Offline: only the page itself may load.
await tab.route('**/*', (route) => (route.request().url().startsWith(url) || route.request().url().startsWith('data:') ? route.continue() : route.abort()));
tab.on('pageerror', (e) => console.error('page error:', e.message));

mkdirSync(dir, { recursive: true });
let written = 0;
// The page calls this once per finished frame, in order, and waits for it.
await tab.exposeFunction('saveFrame', (index, t, dataUrl) => {
  const png = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
  writeFileSync(join(dir, `frame-${String(index).padStart(5, '0')}.png`), png);
  written++;
  process.stdout.write(`\rframe ${index + 1}  sim ${t.toFixed(2)} s`);
});
await tab.goto(url);
await tab.waitForFunction(() => typeof window.photorealFilm === 'function');
await tab.evaluate(() => window.photorealReady);
const t0 = Date.now();
const result = await tab.evaluate(
  (o) => window.photorealFilm(o, 'saveFrame'),
  { fps, start: opt('start', 0), frames: opt('frames', 48), speed: opt('speed', 1), samples: opt('samples', 128), width, ...(height ? { height } : {}), seed: opt('seed', 1), denoise: !args.includes('--no-denoise') },
);
await browser.close();
console.log(`\n${dir}/: ${written} frames (${(written / fps).toFixed(1)} s of film at ${fps} fps) in ${((Date.now() - t0) / 1000).toFixed(1)} s${result.seeded ? '' : '; the sampler was not seeded'}`);
console.log(`Make the video: ffmpeg -framerate ${fps} -i ${dir}/frame-%05d.png -c:v libx264 -pix_fmt yuv420p -crf 18 film.mp4`);
