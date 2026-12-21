// A FlowView with "Enter VR" and "AR on a table" buttons (openflow3d/xr).
// Without WebXR (most desktop browsers) the buttons say why instead.
// In VR: point at the floor and pull the trigger to teleport, push the
// thumbstick sideways to turn, point at a tote or a machine to see what it is,
// and squeeze the grip for the menu (play, speed, tabletop, ride along, exit).
import { Timeline } from '../../src/core/index.js';
import { FlowView } from '../../src/three/index.js';
import { goodsToPerson } from '../scenarios/goods-to-person.js';

const timeline = new Timeline((sim) => goodsToPerson(sim, { stations: 3, levels: 6, bays: 16 }), { seed: 7 });
const view = new FlowView({ container: document.getElementById('view')!, source: timeline, speed: 1 });
(globalThis as unknown as { view: FlowView }).view = view;

const msg = document.getElementById('msg')!;
const vr = document.getElementById('vr') as HTMLButtonElement;
const ar = document.getElementById('ar') as HTMLButtonElement;

// The XR code is loaded only when it is needed (a separate chunk with a bundler; here esbuild inlines it).
const xrModule = () => import('../../src/xr/index.js');

// Say at once what this browser can do, so nobody puts a headset on for nothing.
void xrModule().then(async ({ xrSupport }) => {
  const s = await xrSupport();
  vr.disabled = !s.vr;
  ar.disabled = !s.ar;
  if (s.reason) msg.textContent = s.reason;
  else if (!s.ar) msg.textContent = 'VR is available here; AR is not.';
});

async function go(mode: 'vr' | 'ar'): Promise<void> {
  const { enterXR } = await xrModule();
  msg.textContent = '';
  try {
    const xr = await enterXR(view, { mode });
    vr.disabled = ar.disabled = true;
    await xr.ended;
    msg.textContent = 'Back from XR: the view is as it was.';
  } catch (e) {
    msg.textContent = e instanceof Error ? e.message.replace(/^enterXR: /, '') : String(e);
  } finally {
    const { xrSupport } = await xrModule();
    const s = await xrSupport();
    vr.disabled = !s.vr;
    ar.disabled = !s.ar;
  }
}
vr.onclick = () => void go('vr');
ar.onclick = () => void go('ar');
