// Write a small synthetic dataset: a few frames of the goods-to-person example
// with randomised lights, materials, camera and distractors, each as a picture,
// a semantic class mask, a 16-bit depth image and its metadata, plus one COCO
// file with every object's compressed RLE mask, box and visibility.
//
//   npm run build && node examples/synth/write-dataset.mjs out-dir [--frames 4] [--seed 7] [--no-launch]
//
// The frames are rendered with WebGL, so a browser draws them: the script serves
// examples/browser/synth.html on 127.0.0.1, opens it in headless Chrome (CHROME_PATH,
// or Chrome where it usually is) and writes what the page posts back. With
// --no-launch it prints the address for you to open in any browser instead.
// Nothing is fetched from the network.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { cocoDataset, compressCoco, synthFrameFiles } from '../../dist/synth/index.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(`--${k}`) ? Number(args[args.indexOf(`--${k}`) + 1]) : d);
const outDir = args.find((a, i) => !a.startsWith('--') && !['--frames', '--seed'].includes(args[i - 1]));
const frames = opt('frames', 4);
const seed = opt('seed', 7);
if (!outDir || !(Number.isInteger(frames) && frames > 0 && frames <= 1000) || !Number.isSafeInteger(seed)) {
  console.error('usage: node examples/synth/write-dataset.mjs <out-dir> [--frames 1-1000] [--seed n] [--no-launch]');
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });

// The page, bundled as `npm run demo` bundles it.
const bundle = await build({ entryPoints: [join(root, 'examples/browser/synth.ts')], bundle: true, format: 'esm', target: 'es2022', write: false, minify: true, legalComments: 'none' });
const page = readFileSync(join(root, 'examples/browser/synth.html'), 'utf8').replace('/*__DEMO__*/', () => bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script'));

const decode = (s, Type) => {
  const b = Buffer.from(s, 'base64');
  const copy = new Uint8Array(b); // aligned for 16-bit views
  return new Type(copy.buffer, 0, copy.byteLength / Type.BYTES_PER_ELEMENT);
};
const written = [];
let chrome = null;
let profile = null;
const finished = new Promise((done, fail) => {
  const server = createServer((req, res) => {
    if (req.method === 'GET' && req.url.startsWith('/?')) return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page);
    if (req.method !== 'POST') return void res.writeHead(404).end();
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => {
      try {
        const body = Buffer.concat(parts).toString('utf8');
        if (req.url === '/frame') {
          const f = JSON.parse(body);
          const semantic = f.metadata.semantic.bitDepth === 8 ? decode(f.semantic, Uint8Array) : decode(f.semantic, Uint16Array);
          const frame = { width: f.width, height: f.height, rgb: decode(f.rgb, Uint8Array), semantic, depth16: decode(f.depth16, Uint16Array), depth: new Float32Array(0), objects: f.objects, metadata: f.metadata };
          const files = synthFrameFiles(frame);
          for (const [name, bytes] of Object.entries(files)) writeFileSync(join(outDir, name), bytes);
          written.push({ file: `frame-${String(f.metadata.frame).padStart(6, '0')}.png`, width: f.width, height: f.height, objects: f.objects });
          console.log(`${Object.keys(files).join('  ')}  (${f.objects.length} objects)`);
          res.writeHead(204).end();
        } else if (req.url === '/done') {
          res.writeHead(204).end();
          console.log(body);
          server.close();
          done();
        } else res.writeHead(404).end();
      } catch (e) {
        res.writeHead(500).end();
        fail(e);
      }
    });
  });
  server.listen(0, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${server.address().port}/?post=${frames}&seed=${seed}`;
    if (args.includes('--no-launch')) return console.log(`Open ${url} in a browser with WebGL.`);
    const path = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find(existsSync);
    if (!path) return fail(new Error('No Chrome found: set CHROME_PATH, or use --no-launch and open the address yourself'));
    profile = mkdtempSync(join(tmpdir(), 'of3d-synth-'));
    // SwiftShader draws on the CPU, so this works without a GPU too.
    chrome = spawn(path, ['--headless=new', `--user-data-dir=${profile}`, '--no-first-run', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', url], { stdio: 'ignore' });
    chrome.on('exit', (code) => code && fail(new Error(`Chrome exited with ${code}`)));
  });
});
try {
  await finished;
  const coco = compressCoco(cocoDataset(written, 'openflow3d synthetic data: goods-to-person example'));
  writeFileSync(join(outDir, 'coco.json'), `${JSON.stringify(coco)}\n`);
  console.log(`coco.json: ${coco.images.length} images, ${coco.annotations.length} annotations → ${resolve(outDir)}`);
} finally {
  if (chrome && chrome.exitCode === null) {
    const exited = new Promise((ok) => chrome.once('exit', ok));
    chrome.kill();
    await Promise.race([exited, new Promise((ok) => setTimeout(ok, 5000))]);
  }
  if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
