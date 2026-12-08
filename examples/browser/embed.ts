// A host page driving a sandboxed scene (made by `openflow3d build`) through postMessage.
import { connectScene } from '../../src/embed/index.js';

const iframe = document.getElementById('scene') as HTMLIFrameElement;
const $ = (id: string) => document.getElementById(id)!;
// Connect first, so the host is listening before the scene loads and announces itself.
const scene = connectScene(iframe);
const html = await (await fetch('scene.html')).text();
iframe.srcdoc = html; // sandbox="allow-scripts": opaque origin, no access to this page
const info = await scene.ready;
$('title').textContent = info.title;
($('seek') as HTMLInputElement).max = String(info.duration);
scene.showControls(false);
$('play').onclick = () => scene.play();
$('pause').onclick = () => scene.pause();
($('seek') as HTMLInputElement).oninput = (e) => scene.seek(Number((e.target as HTMLInputElement).value));
for (const b of document.querySelectorAll<HTMLButtonElement>('[data-heat]')) b.onclick = () => scene.setHeat((b.dataset.heat || null) as never);
scene.onFrame((f) => {
  $('clock').textContent = `${Math.floor(f.time)} s ${f.playing ? '▶' : '❚❚'}`;
  $('kpis').innerHTML = f.kpis.map((k) => `<div><span>${k.name}</span><b>${k.value < 1 && k.value % 1 ? `${Math.round(k.value * 100)}%` : Math.round(k.value)}</b></div>`).join('');
});
(globalThis as unknown as { scene: typeof scene }).scene = scene;
