import { Path, Simulation, vec3 } from '../../src/core/index.js';
import { FlowView } from '../../src/three/index.js';

// Closed conveyor loops full of moving loads: ?loops=50&per=100 (5,000 loads) by default; ?loops=200&per=100 for 20,000.
const q = new URLSearchParams(location.search);
const loops = Number(q.get('loops') ?? 50);
const perLoop = Number(q.get('per') ?? 100);
const sim = new Simulation({ seed: 1 });
for (let i = 0; i < loops; i++) {
  const x = (i % 20) * 14;
  const z = Math.floor(i / 20) * 30;
  const path = Path.from(vec3(x, 0.8, z), 90).straight(20).arc(3, 180).straight(20).arc(3, 180).build();
  const t = sim.track({ id: `loop${i}`, path, speed: 1 + (i % 5) * 0.2, spacing: 0.02 });
  t.connect(t);
  // Spread loads round the loop.
  const pitch = path.length / perLoop;
  for (let k = perLoop - 1; k >= 0; k--) {
    const l = sim.createLoad({ length: Math.min(0.6, pitch - 0.05), color: [0x2f6fd6, 0x0f9d8a, 0x8a4fd1, 0xd1662f][k % 4] });
    t.loads.push(l);
    l.holder = t;
    l.s = k * pitch;
  }
  t.loads.reverse();
}
const view = new FlowView({ container: document.getElementById('view')!, source: sim, speed: Number(q.get('speed') ?? 1), stats: true });
(globalThis as unknown as { view: FlowView }).view = view;
const hud = document.getElementById('hud')!;
let frames = 0;
let t0 = performance.now();
view.on('frame', () => {
  frames++;
  const now = performance.now();
  if (now - t0 > 1000) {
    hud.textContent = `${view.loads.count} loads · ${((frames * 1000) / (now - t0)).toFixed(0)} fps · speed ${view.speed}×${view.lagging ? ' (lagging)' : ''}`;
    frames = 0;
    t0 = now;
  }
});
